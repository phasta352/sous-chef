// Pantry item API: list, add, update, delete, and barcode lookup.

export const CATEGORIES = ['pantry', 'fridge', 'freezer', 'spices'];

// Swappable in tests.
export const deps = {
  fetch: (...args) => fetch(...args),
};

const OFF_URL = 'https://world.openfoodfacts.org/api/v2/product/';
const OFF_FIELDS = 'product_name,product_name_en,product_name_fr,product_name_de,generic_name,brands,categories_tags';
// Open Food Facts asks API users to identify their app with a User-Agent.
const OFF_USER_AGENT = 'SousChef/0.2 (personal household pantry app)';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function normalizeBarcode(raw) {
  if (raw == null) return null;
  const digits = String(raw).replace(/\s+/g, '');
  if (digits === '') return null;
  if (!/^[0-9A-Za-z\-]{4,64}$/.test(digits)) throw new HttpError(400, 'That barcode looks invalid');
  return digits;
}

function cleanName(raw) {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new HttpError(400, 'Name is required');
  if (name.length > 120) throw new HttpError(400, 'Name is too long (120 characters max)');
  return name;
}

function cleanCategory(raw) {
  let category = String(raw ?? 'pantry').toLowerCase();
  // The "Other" shelf was removed; an older copy of the app may still send it.
  if (category === 'other') category = 'pantry';
  if (!CATEGORIES.includes(category)) throw new HttpError(400, 'Unknown category');
  return category;
}

/** Guess one of our categories from Open Food Facts category tags. */
export function guessCategory(tags = []) {
  const t = tags.join(' ');
  if (/frozen|ice-creams/.test(t)) return 'freezer';
  if (/spices|herbs|condiments|seasonings|salts|peppers/.test(t)) return 'spices';
  if (/dairies|dairy|cheeses|yogurts|milks|butters|meats|fishes|seafood|eggs|fresh|refrigerated|hams|sausages|creams/.test(t)) return 'fridge';
  return 'pantry';
}

/** Turn an Open Food Facts API response into a suggestion, or null if not found. */
export function parseOpenFoodFacts(data) {
  if (!data || data.status !== 1 || !data.product) return null;
  const p = data.product;
  const baseName = [p.product_name, p.product_name_en, p.product_name_fr, p.product_name_de, p.generic_name]
    .map((s) => (s || '').trim())
    .find(Boolean);
  if (!baseName) return null;
  const brand = (p.brands || '').split(',')[0].trim();
  const name = brand && !baseName.toLowerCase().includes(brand.toLowerCase()) ? `${baseName} (${brand})` : baseName;
  return { name: name.slice(0, 120), category: guessCategory(p.categories_tags || []) };
}

async function lookupOpenFoodFacts(barcode) {
  try {
    const res = await deps.fetch(`${OFF_URL}${encodeURIComponent(barcode)}.json?fields=${OFF_FIELDS}`, {
      headers: { 'User-Agent': OFF_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 404) return null;
    if (!res.ok) return { error: true };
    return parseOpenFoodFacts(await res.json());
  } catch {
    return { error: true };
  }
}

const MAX_QUANTITY = 999;

/** Work out the quantity from a request body: explicit quantity wins, else inStock. */
function quantityFrom(body, current = null) {
  if ('quantity' in body && body.quantity !== null && body.quantity !== '') {
    const q = Number(body.quantity);
    if (!Number.isInteger(q) || q < 0 || q > MAX_QUANTITY) throw new HttpError(400, `Quantity must be a whole number from 0 to ${MAX_QUANTITY}`);
    return q;
  }
  if ('inStock' in body) {
    if (!body.inStock) return 0;
    return current && current > 0 ? current : 1;
  }
  return null;
}

function rowToItem(row) {
  return {
    id: row.id,
    barcode: row.barcode,
    name: row.name,
    category: CATEGORIES.includes(row.category) ? row.category : 'pantry',
    quantity: row.quantity,
    inStock: row.quantity > 0,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

async function getItem(db, id) {
  const row = await db.prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'Item not found');
  return rowToItem(row);
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'Expected a JSON body');
  }
}

export async function listItems(env) {
  const { results } = await env.DB.prepare('SELECT * FROM items ORDER BY category, name COLLATE NOCASE').all();
  return results.map(rowToItem);
}

/**
 * Look up a scanned barcode. Checks our own pantry first (so remembered
 * items are instant), then Open Food Facts.
 */
export async function lookupBarcode(env, rawBarcode) {
  const barcode = normalizeBarcode(rawBarcode);
  if (!barcode) throw new HttpError(400, 'Barcode is required');

  const row = await env.DB.prepare('SELECT * FROM items WHERE barcode = ?').bind(barcode).first();
  if (row) return { barcode, source: 'pantry', item: rowToItem(row) };

  const off = await lookupOpenFoodFacts(barcode);
  if (off && !off.error) return { barcode, source: 'openfoodfacts', suggestion: off };
  return { barcode, source: 'none', lookupFailed: Boolean(off?.error) };
}

export async function createItem(env, request, email) {
  const body = await readJson(request);
  const barcode = normalizeBarcode(body.barcode);
  const name = cleanName(body.name);
  const category = cleanCategory(body.category);
  const quantity = quantityFrom(body) ?? 1;
  const inStock = quantity > 0 ? 1 : 0;

  if (barcode) {
    // Same barcode scanned again: update the existing item instead of duplicating it.
    const row = await env.DB.prepare(
      `INSERT INTO items (barcode, name, category, in_stock, quantity, updated_by)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (barcode) DO UPDATE SET
         name = excluded.name, category = excluded.category, in_stock = excluded.in_stock,
         quantity = excluded.quantity, updated_by = excluded.updated_by, updated_at = datetime('now')
       RETURNING *`,
    ).bind(barcode, name, category, inStock, quantity, email).first();
    return rowToItem(row);
  }

  const row = await env.DB.prepare(
    'INSERT INTO items (name, category, in_stock, quantity, updated_by) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING *',
  ).bind(name, category, inStock, quantity, email).first();
  return rowToItem(row);
}

export async function updateItem(env, request, id, email) {
  const body = await readJson(request);
  const sets = [];
  const values = [];
  if ('name' in body) { sets.push('name = ?'); values.push(cleanName(body.name)); }
  if ('category' in body) { sets.push('category = ?'); values.push(cleanCategory(body.category)); }
  if ('quantity' in body || 'inStock' in body) {
    const current = await env.DB.prepare('SELECT quantity FROM items WHERE id = ?').bind(id).first();
    if (!current) throw new HttpError(404, 'Item not found');
    const q = quantityFrom(body, current.quantity);
    if (q !== null) {
      sets.push('quantity = ?', 'in_stock = ?');
      values.push(q, q > 0 ? 1 : 0);
    }
  }
  if (sets.length === 0) throw new HttpError(400, 'Nothing to update');
  sets.push("updated_at = datetime('now')", 'updated_by = ?');
  values.push(email, id);

  const row = await env.DB.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ? RETURNING *`)
    .bind(...values)
    .first();
  if (!row) throw new HttpError(404, 'Item not found');
  return rowToItem(row);
}

export async function deleteItem(env, id) {
  await getItem(env.DB, id);
  await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
  return { deleted: id };
}
