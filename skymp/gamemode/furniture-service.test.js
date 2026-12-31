'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const furniture = require('./furniture-service');
const spots = require('./data/furniture-spots.json');

const A = 0xff000001;
const B = 0xff000002;
const C = 0xff000003;
const D = 0xff000004;
const BENCH = 0x500; // CommonBench01, three seats
const BED = 0x501; // CommonBedDouble01, two places
const ROLL = 0x502; // Bedroll01
const CHAIR = 0x503;

let now;
let sent;
let notes;
let props;
let subs;

function setup() {
  now = 1e6;
  sent = [];
  notes = [];
  subs = new Map();
  const at = (pos, rot = 0) => ({ pos, rot: [0, 0, rot], cellOrWorldDesc: '3c:Skyrim.esm' });
  props = new Map([
    [BENCH, { baseDesc: '2e6cf:Skyrim.esm', locationalData: at([1000, 1000, 0]) }],
    [BED, { baseDesc: '3b6e8:Skyrim.esm', locationalData: at([0, 0, 10], 90) }],
    [ROLL, { baseDesc: '36ed3:Skyrim.esm', locationalData: at([0, 0, 0]) }],
    [CHAIR, { baseDesc: 'c1a1:Skyrim.esm', locationalData: at([0, 0, 0]) }],
    ...[A, B, C, D].map((id) => [id, { locationalData: at([1000, 940, 0]) }])
  ]);
  const mp = {
    get: (id, p) => (props.get(id) || {})[p],
    set: (id, p, value) => { if (value) sent.push({ id, ...value }); },
    makeProperty() {},
    makeEventSource() {}
  };
  furniture.initialize({
    mp: () => mp,
    commands: { getActiveCharacterData: (id) => (id >= A && id <= D ? { characterId: id & 0xff } : null), sendNotification: (id, m) => notes.push([id, m]) },
    activationEvents: { subscribe: (n, fn) => subs.set(n, fn), unsubscribe: (n) => subs.delete(n) },
    isDowned: () => false,
    now: () => now,
    logger: { log() {}, error() {} }
  });
}

const press = (target, actor) => {
  if (furniture.guard(target, actor) === false) return 'stopped';
  return furniture.handleActivation(target, actor);
};
const standAt = (actor, pos) => { props.get(actor).locationalData = { pos, rot: [0, 0, 0], cellOrWorldDesc: '3c:Skyrim.esm' }; };

beforeEach(() => { furniture.shutdown(); setup(); });

test('the list has the everyday beds and benches', () => {
  assert.equal(spots.seats['2e6cf:skyrim.esm'].length, 3);
  assert.equal(spots.beds['3b6e8:skyrim.esm'].length, 2);
  assert.equal(spots.beds['1899d:skyrim.esm'].length, 1);
});

test('three sit on a bench for three, the fourth is told', () => {
  assert.equal(press(BENCH, A), false);
  assert.deepEqual([sent[0].op, sent[0].ref, sent[0].pos], ['sit', BENCH, undefined], 'the nearest seat needs no move');
  standAt(A, [1000, 1000, 0]);
  now += 10000;
  assert.equal(press(BENCH, B), false);
  assert.equal(sent[1].pos[0] === 1046 || sent[1].pos[0] === 954, true, 'in front of a free seat');
  assert.equal(sent[1].pos[1], 960);
  press(BENCH, C);
  assert.notEqual(sent[2].pos[0], sent[1].pos[0]);
  assert.equal(press(BENCH, D), 'stopped');
  assert.match(notes[0][1], /no room left/);
});

test('a seat is free again when its player gets up or walks off', () => {
  press(BENCH, A);
  furniture.onReport(A, { up: true });
  press(BENCH, B);
  assert.equal(sent[1].pos, undefined);
  now += 10000;
  standAt(B, [5000, 5000, 0]);
  press(BENCH, C);
  assert.equal(sent[2].pos, undefined);
});

test('the game using the bench itself does not seat the player twice', () => {
  press(BENCH, A);
  now += 1500;
  assert.equal(press(BENCH, A), 'stopped');
  assert.equal(sent.length, 1);
});

test('a bed: lying along it with the head on the pillow, one to a side', () => {
  standAt(A, [0, 0, 0]);
  press(BED, A);
  assert.equal(sent[0].op, 'lie');
  assert.equal(sent[0].rot, 90);
  // Turned by 90 degrees, along the bed is along x.
  assert.ok(Math.abs(sent[0].pos[0] - 6) < 0.01);
  assert.ok(Math.abs(Math.abs(sent[0].pos[1]) - 32) < 0.01);
  press(BED, B);
  assert.ok(Math.abs(sent[1].pos[1] + sent[0].pos[1]) < 0.01);
  assert.equal(press(BED, C), 'stopped');
  assert.match(notes[0][1], /already lying/);
});

test('a bedroll has its head at the other end, and E gets up', () => {
  press(ROLL, A);
  assert.equal(sent[0].rot, 180);
  assert.ok(Math.abs(sent[0].pos[1]) < 0.01);
  standAt(A, sent[0].pos);
  now += 5000;
  assert.equal(press(ROLL, A), 'stopped');
  assert.equal(sent[1].op, 'up');
  now += 2000;
  press(ROLL, A);
  assert.equal(sent[2].op, 'lie');
});

test('a chair for one and everybody who is not a player stay with the game', () => {
  assert.equal(press(CHAIR, A), undefined);
  assert.equal(press(BENCH, 0x77), undefined);
  assert.equal(furniture.labelFor(CHAIR), null);
  assert.equal(furniture.labelFor(BED), 'Lie down');
  assert.equal(furniture.labelFor(BENCH), 'Sit');
});

test('in the game: moved, then turned, then lying; a movement key gets up', () => {
  const real = Date.now;
  let t = 1e6;
  Date.now = () => t;
  try {
    const log = [];
    const p = { x: 0, y: 0, a: 0, drawn: true };
    const pl = {
      isWeaponDrawn: () => p.drawn, sheatheWeapon: () => { p.drawn = false; },
      getPositionX: () => p.x, getPositionY: () => p.y, getAngleZ: () => p.a,
      setPosition: (x, y) => { p.x = x; p.y = y; log.push('move'); }, setAngle: (x, y, z) => { p.a = z; log.push('turn'); },
      getFurnitureReference: () => null
    };
    const on = {};
    const events = [];
    const sp = {
      storage: {}, Game: { getPlayer: () => pl, forceThirdPerson() {} }, Debug: { sendAnimationEvent: (r, n) => log.push(n) },
      Ui: { isTextInputEnabled: () => false }, browser: { isFocused: () => false },
      on: (n, fn) => { on[n] = fn; }, once: (n, fn) => fn()
    };
    const ctx = { value: { seq: 1, op: 'lie', pos: [100, 50, 5], rot: 90 }, state: {}, sp };
    const run = new Function('ctx', furniture.UPDATE_OWNER_SNIPPET);
    new Function('ctx', furniture.SOURCE_SNIPPET)({ sp, sendEvent: (e) => events.push(e) });
    for (let i = 0; i < 40; i++) { run(ctx); t += 100; }
    assert.deepEqual(log, ['move', 'turn', furniture.LIE]);
    on.buttonEvent({ isDown: true, device: 0, code: 16, userEventName: '' });
    assert.equal(events.length, 0);
    on.buttonEvent({ isDown: true, device: 0, code: 17, userEventName: 'Forward' });
    on.buttonEvent({ isDown: true, device: 0, code: 17, userEventName: 'Forward' });
    assert.deepEqual(events, [{ up: true }]);
    assert.equal(log.at(-1), furniture.GET_UP);
  } finally { Date.now = real; }
});
