/**
 * nametag-service.test.js — every observer gets the labels of the players near
 * them, as that observer knows them.
 *
 * Run: node --test nametag-service.test.js
 */

const assert = require('assert');
const { describe, it, beforeEach, after } = require('node:test');

const OBSERVER = 0xff00d001;
const NEAR = 0xff00d002;
const FAR = 0xff00d003;
const OTHER_CELL = 0xff00d004;

const CHAR = {
  [OBSERVER]: { characterId: 901, firstName: 'Alvara', lastName: 'Dawnmere', accountId: 91 },
  [NEAR]: { characterId: 902, firstName: 'Brenna', lastName: 'Coldhearth', accountId: 92 },
  [FAR]: { characterId: 903, firstName: 'Corvo', lastName: 'Mendax', accountId: 93 },
  [OTHER_CELL]: { characterId: 904, firstName: 'Dagna', lastName: 'Stonehand', accountId: 94 }
};

let active = [];
let positions = {};

const Module = require('module');
const originalLoad = Module._load;
const commandsMock = {
  listActiveActorIds: () => [...active],
  getActiveCharacterData: (actorId) => CHAR[actorId] || null,
  sendNotification: () => {}
};
Module._load = function (request) {
  if (request === './database' || request.endsWith('/database')) return { init: () => {}, query: async () => [] };
  if (request === './commands' || request.endsWith('/commands')) return commandsMock;
  return originalLoad.apply(this, arguments);
};

const nametag = require('./nametag-service');
const identity = require('./identity-service');
const titles = require('./title-service');

let titleText = {};
function configureTitles() {
  titles._resetForTest();
  titles.configure({
    db: { query: async () => [] },
    commands: commandsMock,
    identity,
    holdstone: { getIndex: () => null },
    skillsService: { skillLevel: async () => 0 },
    now: () => 0,
    logger: { error: () => {}, log: () => {} }
  });
}

const written = new Map();
global.mp = {
  get: (actorId, prop) => (prop === 'locationalData' ? positions[actorId] : undefined),
  set: (actorId, prop, value) => { if (prop === nametag.PROPERTY) written.set(actorId, value); }
};

after(() => {
  Module._load = originalLoad;
  delete global.mp;
  titles._resetForTest();
});

const CELL_A = '3c:Skyrim.esm';
const CELL_B = '1a2b:Skyrim.esm';

function reset() {
  active = [OBSERVER, NEAR, FAR, OTHER_CELL];
  positions = {
    [OBSERVER]: { pos: [0, 0, 0], cellOrWorldDesc: CELL_A },
    [NEAR]: { pos: [300, 0, 0], cellOrWorldDesc: CELL_A },
    [FAR]: { pos: [nametag.RANGE + 500, 0, 0], cellOrWorldDesc: CELL_A },
    [OTHER_CELL]: { pos: [10, 0, 0], cellOrWorldDesc: CELL_B }
  };
  written.clear();
  nametag._lastSent.clear();
  for (const c of Object.values(CHAR)) identity.forgetKnownIdentities(c.characterId);
  configureTitles();
}

const candidates = () => active.map((actorId) => ({ actorId, pos: positions[actorId].pos, cell: positions[actorId].cellOrWorldDesc }));

describe('nametag: who is near', () => {
  beforeEach(reset);

  it('same cell and within range only, never yourself', () => {
    assert.deepEqual(nametag.nearby(OBSERVER, candidates()), [NEAR]);
  });

  it('no cell known: nobody', () => {
    positions[OBSERVER].cellOrWorldDesc = null;
    assert.deepEqual(nametag.nearby(OBSERVER, candidates()), []);
  });
});

describe('nametag: labels per observer', () => {
  beforeEach(reset);

  it('a stranger reads Stranger; once introduced, their name', () => {
    assert.deepEqual(nametag.buildPayload(OBSERVER, [NEAR]).names, { [NEAR]: identity.UNKNOWN_NAME });
    identity.cacheKnownIdentity(901, 902, 'Brenna Coldhearth', 'introduced');
    assert.deepEqual(nametag.buildPayload(OBSERVER, [NEAR]).names, { [NEAR]: 'Brenna Coldhearth' });
  });

  it('the tick sends each observer their own labels, and nothing again when nothing changed', () => {
    active = [OBSERVER, NEAR];
    identity.cacheKnownIdentity(901, 902, 'Brenna', 'introduced');
    nametag.tick();
    assert.deepEqual(written.get(OBSERVER).names, { [NEAR]: 'Brenna' });
    assert.deepEqual(written.get(NEAR).names, { [OBSERVER]: identity.UNKNOWN_NAME }, 'introductions go one way');
    written.clear();
    nametag.tick();
    assert.equal(written.size, 0);
  });

  it('whoever walks away is dropped from the labels', () => {
    active = [OBSERVER, NEAR];
    nametag.tick();
    positions[NEAR] = { pos: [nametag.RANGE + 100, 0, 0], cellOrWorldDesc: CELL_A };
    nametag.tick();
    assert.deepEqual(written.get(OBSERVER).names, {});
  });

  it('labelBetween is what the look prompt shows', () => {
    assert.equal(nametag.labelBetween(OBSERVER, NEAR), identity.UNKNOWN_NAME);
    assert.equal(nametag.labelBetween(OBSERVER, 0xff00dfff), identity.UNKNOWN_NAME);
  });
});

describe('nametag: client snippet', () => {
  it('names go on the actor and into storage; nothing is drawn over heads', () => {
    const s = nametag.CLIENT_SNIPPET;
    assert.ok(s.includes('setDisplayName'));
    assert.ok(s.includes('storage.oathboundNames'));
    assert.ok(s.includes('getFormIdInClientFormat'));
    assert.ok(!s.includes('worldPointToScreenPoint'));
    assert.ok(!s.includes("ctx.sp.on('update'"));
    assert.doesNotThrow(() => new Function('ctx', s));
  });
});
