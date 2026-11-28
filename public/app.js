import { createScanner } from './scanner.js';
import { api, toast, el, store, matchesSearch } from './lib.js';
import { initRecipes } from './recipes.js';
import { initShopping } from './shopping.js';

const CATEGORY_LABELS = {
  pantry: 'Pantry',
  fridge: 'Fridge',
  freezer: 'Freezer',
  spices: 'Spices & herbs',
  other: 'Other',
};
// Shorter names for the shelf tabs, so all five fit across a phone screen.
const SHELF_TAB_LABELS = { ...CATEGORY_LABELS, spices: 'Spices' };
const SHELF_KEY = 'sous-chef:shelf';

function savedShelf() {
  try {
    const v = localStorage.getItem(SHELF_KEY);
    return v && v in CATEGORY_LABELS ? v : 'pantry';
  } catch { return 'pantry'; }
}

const $ = (id) => document.getElementById(id);
const els = {
  user: $('user'),
  list: $('list'),
  error: $('error'),
  search: $('search'),
  shelves: $('shelves'),
  chips: document.querySelectorAll('#view-pantry .chip[data-filter]'),
  scanBtn: $('scan-btn'),
  addBtn: $('add-btn'),
  scanner: $('scanner'),
  video: $('video'),
  scanStatus: $('scan-status'),
  scanCancel: $('scan-cancel'),
  typeForm: $('type-form'),
  typeBarcode: $('type-barcode'),
  itemDialog: $('item-dialog'),
  itemForm: $('item-form'),
  itemTitle: $('item-title'),
  itemNote: $('item-note'),
  itemName: $('item-name'),
  itemCategory: $('item-category'),
  itemQty: $('item-qty'),
  itemQtyMinus: $('item-qty-minus'),
  itemQtyPlus: $('item-qty-plus'),
  itemBarcode: $('item-barcode'),
  itemDelete: $('item-delete'),
  itemCancel: $('item-cancel'),
  itemSave: $('item-save'),
  knownDialog: $('known-dialog'),
  knownName: $('known-name'),
  knownStatus: $('known-status'),
  knownDone: $('known-done'),
  knownScan: $('known-scan'),
  knownMinus: $('known-minus'),
  knownZero: $('known-zero'),
  knownEdit: $('known-edit'),
  toast: $('toast'),
};

const state = {
  get items() { return store.items; },
  set items(v) { store.setItems(v); },
  filter: 'all',
  shelf: savedShelf(),
  query: '',
  editing: null, // { id?, barcode? }
  known: null,
};

function upsertLocal(item) {
  const i = state.items.findIndex((x) => x.id === item.id);
  if (i >= 0) state.items[i] = item;
  else state.items.push(item);
  store.changed();
}

// ---------- UI helpers ----------

function showError(message) {
  els.error.textContent = message;
  els.error.hidden = !message;
}

// ---------- List ----------

function setShelf(key) {
  state.shelf = key;
  try { localStorage.setItem(SHELF_KEY, key); } catch { /* private mode */ }
}

function renderShelves(searching) {
  els.shelves.replaceChildren();
  els.shelves.classList.toggle('searching', searching);
  for (const [key, label] of Object.entries(SHELF_TAB_LABELS)) {
    const count = state.items.filter((i) => i.category === key).length;
    const selected = !searching && key === state.shelf;
    const tab = el('button', { type: 'button', className: 'shelf', id: `shelf-${key}` }, [
      el('span', { textContent: label }),
      el('span', { className: 'shelf-count', textContent: String(count) }),
    ]);
    tab.dataset.category = key;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(selected));
    tab.setAttribute('aria-controls', 'list');
    tab.addEventListener('click', () => {
      setShelf(key);
      if (state.query) {
        // Tapping a shelf while searching clears the search and opens that shelf.
        els.search.value = '';
        state.query = '';
      }
      render();
    });
    els.shelves.append(tab);
  }
  els.shelves.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function render() {
  const q = state.query.trim();
  const searching = Boolean(q);
  // Searching looks across every shelf; otherwise only the selected shelf is shown.
  const visible = state.items.filter((item) => {
    if (!searching && item.category !== state.shelf) return false;
    if (state.filter === 'have' && !item.inStock) return false;
    if (state.filter === 'need' && item.inStock) return false;
    return matchesSearch(item, q, CATEGORY_LABELS[item.category]);
  });

  els.list.replaceChildren();
  renderShelves(searching);
  els.list.dataset.category = searching ? '' : state.shelf;

  if (state.items.length === 0) {
    els.list.append(el('div', { className: 'empty' }, [
      el('h2', { textContent: 'Your pantry is empty' }),
      el('p', { className: 'muted', textContent: 'Tap “Scan barcode” and point your camera at something from the cupboard.' }),
    ]));
    return;
  }
  if (visible.length === 0) {
    const shelfName = CATEGORY_LABELS[state.shelf].toLowerCase();
    const emptyText = q
      ? `Nothing matches “${q}”.`
      : state.filter === 'all'
        ? `Nothing in ${shelfName} yet.`
        : `Nothing to show in ${shelfName} with this filter.`;
    els.list.append(el('p', { className: 'muted center', textContent: emptyText }));
    if (q) {
      const add = el('button', { type: 'button', className: 'btn', textContent: `Add “${q}”` });
      add.addEventListener('click', () => openItemDialog({ title: 'Add item', name: q }));
      els.list.append(el('p', { className: 'center' }, [add]));
    }
    return;
  }
  if (q) {
    const n = visible.length;
    els.list.append(el('p', { className: 'muted small', textContent: `${n} ${n === 1 ? 'item' : 'items'} found` }));
  }

  for (const [key, label] of Object.entries(CATEGORY_LABELS)) {
    const inGroup = visible
      .filter((i) => i.category === key)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    if (!inGroup.length) continue;

    const ul = el('ul');
    for (const item of inGroup) {
      const nameBtn = el('button', { type: 'button', className: 'item-name', textContent: item.name, title: 'Edit' });
      nameBtn.addEventListener('click', () => openEdit(item));

      const minus = el('button', { type: 'button', className: 'step', textContent: '−', disabled: item.quantity === 0 });
      minus.setAttribute('aria-label', `One less ${item.name}`);
      minus.addEventListener('click', () => setQuantity(item, item.quantity - 1));
      const plus = el('button', { type: 'button', className: 'step', textContent: '+' });
      plus.setAttribute('aria-label', `One more ${item.name}`);
      plus.addEventListener('click', () => setQuantity(item, item.quantity + 1));
      const qty = el('span', { className: 'qty', textContent: item.quantity === 0 ? 'Out' : String(item.quantity) });
      qty.setAttribute('aria-label', `${item.name}: ${item.quantity}`);
      const stepper = el('div', { className: 'stepper' }, [minus, qty, plus]);

      ul.append(el('li', { className: `item ${item.inStock ? 'have' : 'need'}` }, [nameBtn, stepper]));
    }
    const group = el('section', { className: 'group' }, [searching ? el('h2', { textContent: label }) : null, ul]);
    group.dataset.category = key;
    els.list.append(group);
  }
}

// +/- taps update the screen right away and are saved after a short pause,
// so several quick taps become one request.
const pendingQty = new Map();
function setQuantity(item, quantity) {
  const q = Math.max(0, Math.min(999, quantity));
  if (!pendingQty.has(item.id)) pendingQty.set(item.id, { previous: item.quantity });
  item.quantity = q;
  item.inStock = q > 0;
  store.changed();
  render();
  const pending = pendingQty.get(item.id);
  clearTimeout(pending.timer);
  pending.timer = setTimeout(async () => {
    pendingQty.delete(item.id);
    try {
      const { item: updated } = await api(`/api/items/${item.id}`, { method: 'PATCH', body: { quantity: item.quantity } });
      upsertLocal(updated);
      render();
    } catch (err) {
      item.quantity = pending.previous;
      item.inStock = pending.previous > 0;
      store.changed();
      render();
      toast(err.message);
    }
  }, 500);
}

async function setStock(item, inStock) {
  const previous = item.inStock;
  const previousQty = item.quantity;
  item.inStock = inStock; // optimistic
  item.quantity = inStock ? Math.max(1, item.quantity) : 0;
  render();
  try {
    const { item: updated } = await api(`/api/items/${item.id}`, { method: 'PATCH', body: { inStock } });
    upsertLocal(updated);
    render();
    return updated;
  } catch (err) {
    item.inStock = previous;
    item.quantity = previousQty;
    render();
    toast(err.message);
    return null;
  }
}

async function loadItems() {
  try {
    const { items } = await api('/api/items');
    state.items = items;
    showError('');
    render();
  } catch (err) {
    showError(err.message);
    els.list.replaceChildren();
  }
}

// ---------- Add / edit dialog ----------

function openItemDialog({ title, note = '', name = '', category = 'pantry', quantity = 1, barcode = null, id = null }) {
  state.editing = { id, barcode };
  els.itemTitle.textContent = title;
  els.itemNote.textContent = note;
  els.itemNote.hidden = !note;
  els.itemName.value = name;
  els.itemCategory.value = category;
  els.itemQty.value = String(quantity);
  els.itemBarcode.textContent = barcode ? `Barcode ${barcode} will be remembered for next time.` : '';
  els.itemBarcode.hidden = !barcode;
  els.itemDelete.hidden = !id;
  els.itemSave.disabled = false;
  els.itemDialog.showModal();
  if (!name) setTimeout(() => els.itemName.focus(), 50);
}

function openEdit(item) {
  openItemDialog({
    title: 'Edit item',
    id: item.id,
    name: item.name,
    category: item.category,
    quantity: item.quantity,
    barcode: null,
  });
  if (item.barcode) {
    els.itemBarcode.textContent = `Barcode ${item.barcode}`;
    els.itemBarcode.hidden = false;
  }
}

els.itemForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    name: els.itemName.value,
    category: els.itemCategory.value,
    quantity: Number(els.itemQty.value || 0),
  };
  els.itemSave.disabled = true;
  try {
    const { id, barcode } = state.editing;
    const { item } = id
      ? await api(`/api/items/${id}`, { method: 'PATCH', body })
      : await api('/api/items', { method: 'POST', body: { ...body, barcode } });
    upsertLocal(item);
    if (!state.query) setShelf(item.category); // show the shelf the item now lives on
    render();
    els.itemDialog.close();
    toast(id ? 'Saved' : `Added ${item.name}`);
  } catch (err) {
    toast(err.message);
    els.itemSave.disabled = false;
  }
});

els.itemCancel.addEventListener('click', () => els.itemDialog.close());
function bumpDialogQty(delta) {
  const q = Math.max(0, Math.min(999, (parseInt(els.itemQty.value, 10) || 0) + delta));
  els.itemQty.value = String(q);
}
els.itemQtyMinus.addEventListener('click', () => bumpDialogQty(-1));
els.itemQtyPlus.addEventListener('click', () => bumpDialogQty(1));

els.itemDelete.addEventListener('click', async () => {
  const { id } = state.editing;
  if (!id) return;
  if (els.itemDelete.dataset.confirm !== 'yes') {
    els.itemDelete.dataset.confirm = 'yes';
    els.itemDelete.textContent = 'Tap again to delete';
    return;
  }
  try {
    await api(`/api/items/${id}`, { method: 'DELETE' });
    state.items = state.items.filter((i) => i.id !== id);
    render();
    els.itemDialog.close();
    toast('Deleted');
  } catch (err) {
    toast(err.message);
  }
});

els.itemDialog.addEventListener('close', () => {
  els.itemDelete.dataset.confirm = '';
  els.itemDelete.textContent = 'Delete';
});

els.addBtn.addEventListener('click', () => openItemDialog({ title: 'Add item', category: state.shelf }));

// ---------- Known item dialog (scanned something already in the pantry) ----------

// Scanning something you already have adds one straight away (you just bought it).
// The dialog confirms it and offers the other cases: you used one, or used it all.
function openKnown(item) {
  const before = item.quantity;
  state.known = { id: item.id, before };
  setQuantity(item, before + 1);
  els.knownName.textContent = item.name;
  els.knownStatus.textContent = `Added 1. You now have ${before + 1}.`;
  els.knownMinus.disabled = before === 0;
  els.knownZero.disabled = false;
  els.knownDialog.showModal();
}

function knownItem() {
  return state.items.find((i) => i.id === state.known.id);
}

function knownApply(quantity) {
  const item = knownItem();
  els.knownDialog.close();
  if (!item) return;
  setQuantity(item, Math.max(0, quantity));
  toast(item.quantity === 0 ? `${item.name}: used up, added to shopping` : `${item.name}: ${item.quantity}`);
}

els.knownDone.addEventListener('click', () => els.knownDialog.close());
els.knownMinus.addEventListener('click', () => knownApply(state.known.before - 1));
els.knownZero.addEventListener('click', () => knownApply(0));
els.knownScan.addEventListener('click', () => {
  els.knownDialog.close();
  els.scanBtn.click();
});
els.knownEdit.addEventListener('click', () => {
  els.knownDialog.close();
  const item = knownItem();
  if (item) openEdit(item);
});

// ---------- Scanning ----------

const scanner = createScanner(els.video);

function closeScanner() {
  scanner.stop();
  els.scanner.hidden = true;
  els.typeBarcode.value = '';
}

async function handleBarcode(barcode) {
  closeScanner();
  toast('Looking it up…');
  try {
    const result = await api(`/api/lookup/${encodeURIComponent(barcode)}`);
    els.toast.hidden = true;
    if (result.source === 'pantry') {
      if (!state.query) setShelf(result.item.category);
      upsertLocal(result.item);
      render();
      openKnown(result.item);
    } else if (result.source === 'openfoodfacts') {
      openItemDialog({
        title: 'Add item',
        note: 'Found it. Check the name and save.',
        name: result.suggestion.name,
        category: result.suggestion.category,
        barcode: result.barcode,
      });
    } else {
      openItemDialog({
        title: 'Add item',
        note: result.lookupFailed
          ? "Couldn't reach the product database. Type the name and it'll be remembered."
          : "This barcode isn't in the product database. Type the name and it'll be remembered.",
        barcode: result.barcode,
      });
    }
  } catch (err) {
    toast(err.message);
  }
}

els.scanBtn.addEventListener('click', async () => {
  els.scanner.hidden = false;
  els.scanStatus.textContent = 'Starting camera…';
  try {
    await scanner.start(handleBarcode);
    els.scanStatus.textContent = 'Point the camera at a barcode';
  } catch (err) {
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    els.scanStatus.textContent = denied
      ? 'Camera access was blocked. Allow it in your browser settings, or type the barcode below.'
      : `Camera unavailable: ${err.message || err}. Type the barcode below.`;
  }
});

els.scanCancel.addEventListener('click', closeScanner);

els.typeForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = els.typeBarcode.value.replace(/\s+/g, '');
  if (code) handleBarcode(code);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && !els.scanner.hidden) closeScanner();
});

// ---------- Search & filter ----------

els.search.addEventListener('input', () => {
  state.query = els.search.value;
  render();
});

els.search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    els.search.blur(); // hides the phone keyboard so the results are visible
  } else if (e.key === 'Escape' && els.search.value) {
    els.search.value = '';
    state.query = '';
    render();
  }
});

els.chips.forEach((chip) => {
  chip.addEventListener('click', () => {
    state.filter = chip.dataset.filter;
    els.chips.forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    render();
  });
});

// ---------- Start ----------

// ---------- Tabs ----------

const shopping = initShopping({ setStock });
const recipes = initRecipes({ onShoppingChanged: () => shopping.load() });
const views = { pantry: null, recipes, shopping };

function showView(name) {
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === name)));
  for (const key of Object.keys(views)) document.getElementById(`view-${key}`).hidden = key !== name;
  document.getElementById('pantry-actions').hidden = name !== 'pantry';
  document.body.classList.toggle('on-pantry', name === 'pantry');
  window.scrollTo(0, 0);
  views[name]?.show();
  try { localStorage.setItem('view', name); } catch { /* ignore */ }
}

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

async function init() {
  try {
    const me = await api('/api/me');
    els.user.textContent = me.email;
  } catch (err) {
    showError(err.message);
    return;
  }
  await loadItems();
  shopping.load();
  let start = 'pantry';
  try { start = localStorage.getItem('view') || 'pantry'; } catch { /* ignore */ }
  showView(views[start] !== undefined ? start : 'pantry');
}

// Refresh when coming back to the app, so changes from the other phone show up.
window.addEventListener('focus', () => { if (!els.scanner.hidden) return; loadItems(); });

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

init();
