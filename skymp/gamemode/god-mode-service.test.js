'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const commands = require('./commands');
const admin = require('./admin-service');
const godMode = require('./god-mode-service');

const STAFF = 0xff000001;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PLAYER = 0xff000002;

function fakeMp() {
  const props = new Map();
  const key = (id, k) => `${id}:${k}`;
  return {
    props,
    get: (id, k) => props.get(key(id, k)),
    set: (id, k, v) => props.set(key(id, k), v)
  };
}

describe('god mode (server side)', () => {
  const saved = {};
  let notes; let audit; let roles;

  beforeEach(() => {
    notes = []; audit = []; roles = { [STAFF]: 'owner' };
    global.mp = fakeMp();
    for (const k of ['getActiveCharacterData', 'sendNotification', 'getActorByCharacterNumber', 'onCharacterRemoved']) saved[k] = commands[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) saved[`admin.${k}`] = admin[k];
    commands.getActiveCharacterData = (id) => ({ [STAFF]: { characterId: 1, accountId: 10, charNumber: 1 }, [PLAYER]: { characterId: 2, accountId: 20, charNumber: 2 } }[id] || null);
    commands.sendNotification = (id, text) => notes.push([id, text]);
    commands.getActorByCharacterNumber = (n) => ({ 1: STAFF, 2: PLAYER }[n] || null);
    commands.onCharacterRemoved = () => {};
    admin.hasPermission = (id, p) => p === 'god_mode' && roles[id] === 'owner';
    admin.auditLog = async (...a) => { audit.push(a); };
    admin.getRole = (id) => roles[id] || null;
  });

  afterEach(() => {
    godMode.shutdown();
    for (const k of ['getActiveCharacterData', 'sendNotification', 'getActorByCharacterNumber', 'onCharacterRemoved']) commands[k] = saved[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) admin[k] = saved[`admin.${k}`];
    delete global.mp;
  });

  it('a downed player is left alone by creatures without being refilled', async () => {
    global.mp.set(PLAYER, 'percentages', { health: 0.25, magicka: 0, stamina: 0 });
    godMode.shield(PLAYER, true);
    assert.strictEqual(global.mp.get(PLAYER, godMode.PROPERTY), true);
    assert.strictEqual(godMode.isOn(PLAYER), false);
    godMode._tick();
    assert.deepStrictEqual(global.mp.get(PLAYER, 'percentages'), { health: 0.25, magicka: 0, stamina: 0 });
    await godMode.setGodMode(STAFF, PLAYER, true);
    await godMode.setGodMode(STAFF, PLAYER, false);
    assert.strictEqual(global.mp.get(PLAYER, godMode.PROPERTY), true, 'god mode off keeps the downed flag');
    godMode.shield(PLAYER, false);
    assert.strictEqual(global.mp.get(PLAYER, godMode.PROPERTY), false);
  });

  it('only staff with god_mode can turn it on', async () => {
    const r = await godMode.setGodMode(PLAYER, PLAYER);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(godMode.isOn(PLAYER), false);
  });

  it('only god mode itself keeps them on their feet, not lying downed', async () => {
    godMode.shield(STAFF, true);
    assert.strictEqual(global.mp.get(STAFF, godMode.PROPERTY), true);
    await godMode.setGodMode(STAFF, STAFF, true);
    godMode.shield(STAFF, false);
    assert.strictEqual(global.mp.get(STAFF, godMode.PROPERTY), godMode.GOD);

    const calls = [];
    const paralysis = { value: 1 };
    const actor = { getActorValue: () => paralysis.value, forceActorValue: (_n, v) => { paralysis.value = v; } };
    const ctx = { state: {}, refr: actor, value: godMode.GOD, sp: { storage: {}, Actor: { from: (x) => x }, setPlayerKnockdownProtection: (on) => calls.push(on) } };
    const run = new Function('ctx', godMode.UPDATE_OWNER);
    run(ctx); run(ctx);
    ctx.value = true; run(ctx);
    assert.deepStrictEqual(calls, [true, false]);
    assert.strictEqual(paralysis.value, 0);
    assert.strictEqual(ctx.sp.storage.obGodSelf, true);
  });

  it('keeps health, magicka and stamina full tick after tick', async () => {
    const r = await godMode.setGodMode(STAFF, STAFF);
    assert.deepStrictEqual(r, { ok: true, on: true });
    global.mp.set(STAFF, 'percentages', { health: 0.1, magicka: 0.5, stamina: 0 });
    godMode._tick();
    assert.deepStrictEqual(global.mp.get(STAFF, 'percentages'), { health: 1, magicka: 1, stamina: 1 });
    assert.ok(audit.some((a) => a[2] === 'staff:godOn'));
  });

  it('a dead body is stood up only after the kill has played on the client', async () => {
    await godMode.setGodMode(STAFF, STAFF);
    global.mp.set(STAFF, 'percentages', { health: 0, magicka: 1, stamina: 1 });
    global.mp.set(STAFF, 'isDead', true);
    godMode._tick();
    godMode._tick();
    assert.strictEqual(global.mp.get(STAFF, 'isDead'), true);
    await wait(godMode.STAND_UP_MS + 50);
    assert.strictEqual(global.mp.get(STAFF, 'isDead'), false);
    assert.deepStrictEqual(global.mp.get(STAFF, 'percentages'), { health: 1, magicka: 1, stamina: 1 });
  });

  it('absorbs a fall only while on; toggling turns it off', async () => {
    assert.strictEqual(godMode.absorbDeath(STAFF), false);
    await godMode.setGodMode(STAFF, STAFF);
    global.mp.set(STAFF, 'percentages', { health: 0, magicka: 1, stamina: 1 });
    global.mp.set(STAFF, 'isDead', true);
    assert.strictEqual(godMode.absorbDeath(STAFF), true);
    assert.strictEqual(global.mp.get(STAFF, 'isDead'), true, 'no write inside the death event');
    await wait(godMode.STAND_UP_MS + 50);
    assert.strictEqual(global.mp.get(STAFF, 'isDead'), false);
    assert.strictEqual(global.mp.get(STAFF, 'percentages').health, 1);
    const off = await godMode.setGodMode(STAFF, STAFF);
    assert.deepStrictEqual(off, { ok: true, on: false });
    assert.strictEqual(godMode.absorbDeath(STAFF), false);
  });

  it('staff can turn it on for another player, who is told', async () => {
    await godMode.setGodMode(STAFF, PLAYER, true);
    assert.strictEqual(godMode.isOn(PLAYER), true);
    assert.ok(notes.some(([id, t]) => id === PLAYER && /invulnerable/.test(t)));
  });

  it('/god [player#] toggles by character number', async () => {
    const [cmd] = godMode.commandDefs();
    await cmd.handler(STAFF, '#2');
    assert.strictEqual(godMode.isOn(PLAYER), true);
    await cmd.handler(STAFF, `0x${PLAYER.toString(16)}`); // as the chat hands it over
    assert.strictEqual(godMode.isOn(PLAYER), false);
    await cmd.handler(STAFF, '');
    assert.strictEqual(godMode.isOn(STAFF), true);
    await cmd.handler(STAFF, '99');
    assert.ok(notes.some(([id, t]) => id === STAFF && /Usage/.test(t)));
  });

  it('an actor that is gone drops out of god mode on the next tick', async () => {
    await godMode.setGodMode(STAFF, PLAYER, true);
    global.mp.get = () => { throw new Error('no such actor'); };
    godMode._tick();
    assert.strictEqual(godMode.isOn(PLAYER), false);
  });
});
