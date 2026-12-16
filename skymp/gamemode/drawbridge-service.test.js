'use strict';

const test = require('node:test');
const assert = require('node:assert');
const bridge = require('./drawbridge-service');

const LEVER = 0xac015137;
const OTHER = 0x1234;
const BRIDGE = 0xac015139;
const COLLISION = 0x7dd61;
const GUARD = 0x14, JARL = 0x15, PEASANT = 0x16;

function setup(clock = { t: 100000 }) {
  const calls = [];
  const notes = [];
  const sets = [];
  const mp = {
    get: (id, prop) => (prop === 'baseDesc' ? (id === LEVER ? '015135:Oathbound_Whiterun.esp' : '00000007:Skyrim.esm') : null),
    getDescFromId: (id) => id.toString(16),
    callPapyrusFunction: (type, cls, fn, self, args) => {
      calls.push({ fn, self: self.desc, args });
      return fn === 'GetLinkedRef' ? { type: 'form', desc: 'bridge' } : null;
    },
    makeProperty: () => {},
    set: (id, prop, value) => sets.push({ id, prop, value })
  };
  mp.getIdFromDesc = (desc) => (desc === 'bridge' ? BRIDGE : desc.startsWith('7dd61') ? COLLISION : 0x6a167);
  bridge.shutdown();
  bridge.configure({
    mp: () => mp,
    characterOf: (id) => ({ [GUARD]: { characterId: 1 }, [JARL]: { characterId: 2 }, [PEASANT]: { characterId: 3 } }[id] || null),
    listActive: () => [GUARD, PEASANT],
    notify: (id, text) => notes.push({ id, text }),
    isStaff: () => false,
    onDutyHold: (cid) => (cid === 1 ? 'whiterun' : null),
    isJarlOf: (hold, actor) => hold === 'whiterun' && actor.characterId === 2,
    now: () => clock.t,
    logger: { log() {}, error() {} }
  });
  return { calls, notes, sets };
}

test('only the levers are consumed', () => {
  setup();
  assert.strictEqual(bridge.handleActivation(OTHER, GUARD), undefined);
  assert.strictEqual(bridge.handleActivation(LEVER, GUARD), false);
});

test('a guard on duty raises the linked bridge and shuts the gate', () => {
  const { calls, notes, sets } = setup();
  bridge.handleActivation(LEVER, GUARD);
  assert.deepStrictEqual(bridge.payload(), { bridges: [{ id: BRIDGE, raised: true, seq: 1 }] });
  assert.ok(calls.some((c) => c.fn === 'Enable' && c.self === COLLISION.toString(16)));
  assert.match(notes[0].text, /raise the drawbridge/);
  assert.deepStrictEqual(sets.map((s) => s.id).sort(), [GUARD, PEASANT].sort());
});

test('anyone else finds the lever will not budge', () => {
  const { notes } = setup();
  bridge.handleActivation(LEVER, PEASANT);
  assert.deepStrictEqual(bridge.payload(), { bridges: [] });
  assert.match(notes[0].text, /won't budge/);
});

test('the Jarl can lower it again once the chains stop', () => {
  const clock = { t: 100000 };
  const { calls, notes } = setup(clock);
  bridge.handleActivation(LEVER, GUARD);
  bridge.handleActivation(LEVER, JARL);
  assert.match(notes.at(-1).text, /still moving/);
  clock.t += 7000;
  bridge.handleActivation(LEVER, JARL);
  assert.deepStrictEqual(bridge.payload(), { bridges: [{ id: BRIDGE, raised: false, seq: 2 }] });
  assert.ok(calls.some((c) => c.fn === 'Disable'));
});

test('the client snippet is valid JS', () => {
  assert.doesNotThrow(() => new Function('ctx', bridge.CLIENT_SNIPPET));
});
