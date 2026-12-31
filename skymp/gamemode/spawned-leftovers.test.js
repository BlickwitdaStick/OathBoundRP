'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAdminPanel, PROPERTY } = require('./admin-panel-service');
const { createSpawnFilter, loadConfig } = require('./npc-spawn-filter');

const STAFF = 0xff000001;
const MAMMOTH = 0xff000010;
const SUMMON = 0xff000011;
const BODY = 0xff000012;
const STRAY = 0x2ecc2;
const at = (x, z = 0) => ({ pos: [x, 0, z], rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' });

function setup() {
  const forms = {
    [STAFF]: { type: 'MpActor', baseDesc: '7:Skyrim.esm', locationalData: at(0), actorNeighbors: [MAMMOTH, STRAY, BODY] },
    [MAMMOTH]: { type: 'MpActor', baseDesc: '23ab7:Skyrim.esm', locationalData: at(700, -350) },
    [SUMMON]: { type: 'MpActor', baseDesc: '23ab7:Skyrim.esm', obSummon: { owner: 5 }, locationalData: at(0) },
    [BODY]: { type: 'MpActor', baseDesc: '7:Skyrim.esm', locationalData: at(0) },
    [STRAY]: { type: 'MpActor', baseDesc: '23ab7:Skyrim.esm', locationalData: at(1400), spawnPoint: at(90000), isDead: false }
  };
  const calls = [];
  const api = {
    get: (id, name) => { if (!forms[id]) throw new Error('gone'); return forms[id][name]; },
    set: (id, name, value) => { forms[id][name] = value; },
    getAllForms: () => [STAFF, MAMMOTH, SUMMON, BODY],
    getIdFromDesc: (d) => parseInt(d, 16),
    getDescFromId: (id) => (id & 0xffffff).toString(16),
    callPapyrusFunction: (...a) => calls.push(a),
    destroyActor: (id) => calls.push(['destroy', id])
  };
  const panel = createAdminPanel({
    db: { query: async () => [] },
    commands: { getActiveCharacterData: (id) => (id === STAFF ? { characterId: 1 } : null), sendNotification() {}, listActiveActorIds: () => [STAFF] },
    admin: { getRole: () => 'admin', hasPermission: () => true, auditLog: async () => {} },
    characterNumbers: {}, espm: { lookup: () => ({}) }, godMode: { isOn: () => false }, borders: { isOpen: () => true },
    recordIndex: { status: () => ({ status: 'ready' }), findById: async () => ({ name: 'Mammoth' }) },
    mpApi: () => api, log: { log() {}, error() {} }
  });
  panel.readSaved();
  const act = async (type, data) => { await panel.handleUiEvent(STAFF, { type, data }); return forms[STAFF][PROPERTY].channels; };
  return { act, calls, forms };
}

test('creatures spawned before a restart are on the F8 list again and are removed for good', async () => {
  const { act, calls } = setup();
  await act('admin:creatures:home', { formId: STRAY });
  const after = await act('admin:creatures:despawn', { formId: MAMMOTH });
  assert.equal(after.result.ok, true);
  assert.deepEqual(calls[0].slice(0, 3), ['method', 'ObjectReference', 'Delete']);
  assert.deepEqual(after.spawned.list, []);
});

test('the list leaves out summons and bodies, says how far, and sends a stray of the world home', async () => {
  const { act, forms } = setup();
  const { spawned } = await act('admin:creatures:home', { formId: STRAY });
  assert.deepEqual(spawned.list.map((s) => [s.formId, s.name, s.way]), [[MAMMOTH, 'Mammoth', { metres: 10, above: -5 }]]);
  assert.deepEqual(spawned.near.map((s) => [s.formId, s.world]), [[STRAY, true]]);
  assert.equal(forms[STRAY].locationalData.pos[0], 90000);
});
