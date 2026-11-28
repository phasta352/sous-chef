import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesSearch, fold } from '../public/lib.js';

const item = (name, category = 'pantry') => ({ name, category });

test('empty query matches everything', () => {
  assert.equal(matchesSearch(item('Eggs'), ''), true);
  assert.equal(matchesSearch(item('Eggs'), '   '), true);
});

test('case-insensitive substring match on the name', () => {
  assert.equal(matchesSearch(item('Tinned tomatoes'), 'TOM'), true);
  assert.equal(matchesSearch(item('Tinned tomatoes'), 'basil'), false);
});

test('words can come in any order', () => {
  assert.equal(matchesSearch(item('Tinned tomatoes'), 'tomato tin'), true);
  assert.equal(matchesSearch(item('Tinned tomatoes'), 'tomato beans'), false);
});

test('ignores accents both ways', () => {
  assert.equal(fold('Crème Fraîche'), 'creme fraiche');
  assert.equal(matchesSearch(item('Crème fraîche', 'fridge'), 'creme'), true);
  assert.equal(matchesSearch(item('Creme fraiche', 'fridge'), 'crème'), true);
});

test('matches where the item lives', () => {
  assert.equal(matchesSearch(item('Milk', 'fridge'), 'fridge', 'Fridge'), true);
  assert.equal(matchesSearch(item('Smoked paprika', 'spices'), 'herbs', 'Spices & herbs'), true);
  assert.equal(matchesSearch(item('Milk', 'fridge'), 'fridge milk', 'Fridge'), true);
  assert.equal(matchesSearch(item('Milk', 'fridge'), 'freezer', 'Fridge'), false);
});
