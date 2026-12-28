'use strict';

const test = require('node:test');
const assert = require('node:assert');
const service = require('./training-dummy-service');

const ANN = 0xff000001;
const SWORD = 0x12eb7;
const FLAMES = 0x12fcd;
const DUMMY = 0x1234;

function world(answers = {}) {
  const w = { now: 1000, sent: [], timers: [], answers, api: {} };
  w.api = {
    makeProperty() {}, makeEventSource() {},
    getHitDamage: (id, source, power) => { const a = w.answers[source]; return a ? { ...a, damage: a.damage * (power ? 2 : 1) } : null; },
    set: (id, prop, value) => w.sent.push(value.hits)
  };
  service.shutdown();
  service.initialize({
    mp: () => w.api, commands: { getActiveCharacterData: (id) => (id === ANN ? { characterId: 7 } : null) }, now: () => w.now,
    setTimeout: (fn) => w.timers.push(fn), clearTimeout() {}, logger: { log() {}, error(...m) { throw new Error(m.join(' ')); } }
  });
  w.sent.length = 0;
  w.hit = (source, extra) => w.api._onDummyHit(ANN, { ref: DUMMY, source, ...extra });
  w.last = () => w.sent.at(-1)?.at(-1);
  return w;
}

test('a hit shows the weapon and its enchantment, a power attack is marked', () => {
  const w = world({ [SWORD]: { damage: 17.6, magic: 5, stream: false } });
  w.hit(SWORD);
  assert.strictEqual(w.last().damage, 23);
  assert.strictEqual(w.last().ref, DUMMY);
  assert.ok(!w.last().power);
  w.now += 700;
  w.hit(SWORD, { power: true });
  assert.strictEqual(w.last().damage, 40);
  assert.strictEqual(w.last().power, true);
  assert.ok(w.sent.at(-1)[1].n > w.sent.at(-1)[0].n);
});

test('the same hit reported twice counts once, and what is not in hand not at all', () => {
  const w = world({ [SWORD]: { damage: 10, magic: 0, stream: false } });
  w.hit(SWORD); w.now += 20; w.hit(SWORD);
  w.hit(0x999);
  w.api._onDummyHit(ANN, null);
  assert.strictEqual(w.sent.length, 1);
});

test('a held stream adds up by the time it burned', () => {
  const w = world({ [FLAMES]: { damage: 8, magic: 0, stream: true } });
  for (let i = 0; i <= 40; i++) { w.hit(FLAMES); w.now += 50; }
  const shown = w.sent.map((h) => h.at(-1).damage);
  assert.ok(shown.length >= 3 && shown.length <= 5, `${shown}`);
  const total = shown.reduce((a, b) => a + b, 0);
  assert.ok(total >= 15 && total <= 20, `2 seconds of 8 a second: ${total}`);
});

test('the numbers are cleared from the character afterwards', () => {
  const w = world({ [SWORD]: { damage: 10, magic: 0, stream: false } });
  w.hit(SWORD);
  w.timers.at(-1)();
  assert.deepStrictEqual(w.sent.at(-1), []);
});

function client() {
  const c = { texts: new Map(), next: 1, events: [], on: {} };
  const ref = (base, id) => ({ getFormID: () => id, getBaseObject: () => ({ getFormID: () => base }), getPositionX: () => 1, getPositionY: () => 2, getPositionZ: () => 3 });
  c.ref = ref;
  c.player = { getFormID: () => 0x14, isSneaking: () => false };
  c.ctx = {
    state: {}, sendEvent: (e) => c.events.push(e),
    sp: {
      on: (name, fn) => { c.on[name] = fn; },
      Game: { getPlayer: () => c.player, getFormEx: (id) => ref(0xaaa35, id), getFormFromFile: () => ({ getFormID: () => 0x6b05d0f6 }) },
      ObjectReference: { from: (r) => r }, Utility: { getINIInt: () => 1000 },
      worldPointToScreenPoint: () => [[0.5, 0.5, 0.5]],
      createText: (x, y, label) => { c.texts.set(c.next, label); return c.next++; },
      destroyText: (id) => { assert.ok(c.texts.delete(id)); }, setTextPos() {}, setTextSize() {}, setTextColor() {}
    }
  };
  return c;
}

test("client: only the player's own hits on a dummy are reported", () => {
  const c = client();
  new Function('ctx', service.SOURCE_SNIPPET)(c.ctx);
  const sword = { getFormID: () => SWORD };
  c.on.hit({ aggressor: c.player, target: c.ref(0xdb894, 5), source: sword, isPowerAttack: true });
  c.on.hit({ aggressor: c.player, target: c.ref(0x6b05d0f6, 6), source: null });
  c.on.hit({ aggressor: c.player, target: c.ref(0x1234, 7), source: sword });
  c.on.hit({ aggressor: c.ref(1, 0xff000002), target: c.ref(0xdb894, 5), source: sword });
  assert.deepStrictEqual(c.events, [
    { ref: 5, source: SWORD, power: true, sneak: false },
    { ref: 6, source: 0x1f4, power: false, sneak: false }
  ]);
});

test('client: a number is drawn once and goes away', () => {
  const c = client();
  const frame = new Function('ctx', service.UPDATE_OWNER_SNIPPET);
  const real = Date.now;
  let now = 5000;
  Date.now = () => now;
  try {
    c.ctx.value = { hits: [{ n: 1, ref: 5, damage: 23 }] };
    frame(c.ctx); frame(c.ctx);
    assert.deepStrictEqual([...c.texts.values()], ['23']);
    c.ctx.value = { hits: [{ n: 1, ref: 5, damage: 23 }, { n: 2, ref: 5, damage: 9 }] };
    frame(c.ctx);
    assert.deepStrictEqual([...c.texts.values()], ['23', '9']);
    now += service.SHOWN_MS + 1;
    frame(c.ctx); frame(c.ctx);
    assert.strictEqual(c.texts.size, 0);
  } finally { Date.now = real; }
});

test('client: a hit on a dummy is reported for practice EXP too', () => {
  const { REPORT_SNIPPET } = require('./skills-service');
  const c = client();
  const handlers = {};
  const sword = { getFormID: () => SWORD, getWeaponType: () => 1 };
  const sp = new Proxy(c.ctx.sp, { get: (o, k) => {
    if (k === 'on' || k === 'once') return (name, fn) => { (handlers[name] = handlers[name] || []).push(fn); };
    if (k === 'Actor') return { from: () => null };
    if (k === 'Weapon') return { from: () => sword };
    return o[k];
  } });
  c.player.getEquippedWeapon = (left) => (left ? null : sword);
  new Function('ctx', REPORT_SNIPPET)({ ...c.ctx, sp });
  const hit = (target) => handlers.hit.forEach((fn) => fn({ aggressor: c.player, target, source: sword }));
  hit(c.ref(0x1234, 7));
  assert.strictEqual(c.events.length, 0);
  hit(c.ref(0xaaa35, 5));
  assert.strictEqual(c.events.at(-1).dummy, true);
});
