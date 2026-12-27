'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const favorites = require('./favorites-service');

const PLAYER = 0xff000001;

function setup(t) {
  const props = new Map();
  let character = { characterId: 1 };
  const mp = {
    makeProperty() {},
    get: (id, name) => props.get(name),
    set: (id, name, value) => { props.set(name, value); },
    getDescFromId: (id) => { if (id === 0xbad) throw new Error('no'); return `${id.toString(16)}:Skyrim.esm`; },
    getIdFromDesc: (desc) => { if (/Gone/.test(desc)) throw new Error('no'); return parseInt(desc, 16); }
  };
  favorites.initialize({ mp: () => mp, commands: { getActiveCharacterData: () => character, listActiveActorIds: () => (character ? [PLAYER] : []) } });
  t.after(() => favorites.shutdown());
  return { props, login: (c) => { character = c; favorites.tick(); }, sent: () => props.get('obFavorites'), report: (r) => mp._obFavorites(PLAYER, r) };
}

test('favorites are kept and come back at the next login', (t) => {
  const w = setup(t);
  w.login({ characterId: 1 });
  assert.deepEqual(w.sent().list, []);
  w.report({ key: w.sent().key, list: [{ id: 0x139ad, hotkey: 0 }, { id: 0x12fcd, hotkey: -1 }, { id: 0xff000abc, hotkey: 2 }, { id: 0xbad, hotkey: 1 }, { id: 0x77, hotkey: 99 }] });
  const key = w.sent().key;
  w.login(null);
  w.login({ characterId: 1 });
  assert.notEqual(w.sent().key, key);
  assert.deepEqual(w.sent().list, [{ id: 0x139ad, hotkey: 0 }, { id: 0x12fcd, hotkey: -1 }, { id: 0x77, hotkey: -1 }]);
});

test('a list from another login is not saved, and what lost its plugin is skipped', (t) => {
  const w = setup(t);
  w.props.set('private.obFavoritesSaved', [['139ad:Skyrim.esm', 3], ['1:Gone.esp', 0]]);
  w.login({ characterId: 1 });
  assert.deepEqual(w.sent().list, [{ id: 0x139ad, hotkey: 3 }]);
  w.report({ key: w.sent().key - 1, list: [] });
  assert.equal(w.props.get('private.obFavoritesSaved').length, 2);
});
