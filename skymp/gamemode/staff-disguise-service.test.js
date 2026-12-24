'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const commands = require('./commands');
const admin = require('./admin-service');
const disguise = require('./staff-disguise-service');

const STAFF = 0xff000001;
const PLAYER = 0xff000002;
const WOLF = { baseId: 0x1000, name: 'Wolf', editorId: 'Wolf' };
const BEAR = { baseId: 0x2000, name: 'Brown Bear', editorId: 'EncBear' };
const CREATURES = [WOLF, BEAR, { baseId: 0x3000, name: 'Wolf Spirit', editorId: 'WolfSpirit' }];

function fakeMp() {
  const props = new Map();
  const placed = [];
  const destroyed = [];
  const made = [];
  let next = 0x5000;
  return {
    props, placed, destroyed, made,
    makeProperty: (name) => made.push(['property', name]),
    makeEventSource: (name) => made.push(['eventSource', name]),
    get: (id, k) => props.get(`${id}:${k}`),
    set: (id, k, v) => props.set(`${id}:${k}`, v),
    place: (baseId) => { const id = next++; placed.push([id, baseId]); return id; },
    destroyActor: (id) => destroyed.push(id)
  };
}

describe('staff disguise', () => {
  const saved = {};
  let notes; let audit;

  beforeEach(() => {
    notes = []; audit = [];
    global.mp = fakeMp();
    global.mp.set(STAFF, 'locationalData', { pos: [1, 2, 3], rot: [0, 0, 90], cellOrWorldDesc: 'cell' });
    for (const k of ['getActiveCharacterData', 'sendNotification', 'onCharacterRemoved']) saved[k] = commands[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) saved[`admin.${k}`] = admin[k];
    commands.getActiveCharacterData = (id) => ({ [STAFF]: { characterId: 1, accountId: 10 }, [PLAYER]: { characterId: 2, accountId: 20 } }[id] || null);
    commands.sendNotification = (id, text) => notes.push([id, text]);
    commands.onCharacterRemoved = () => {};
    admin.hasPermission = (id, p) => p === 'staff_disguise' && id === STAFF;
    admin.auditLog = async (...a) => { audit.push(a); };
    admin.getRole = () => 'admin';
    disguise._resetReady();
    disguise._setResolver(async (q) => CREATURES.filter((c) => c.name.toLowerCase().includes(q) || c.editorId.toLowerCase().includes(q)));
  });

  afterEach(() => {
    disguise.shutdown();
    disguise._setResolver(null);
    for (const k of ['getActiveCharacterData', 'sendNotification', 'onCharacterRemoved']) commands[k] = saved[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) admin[k] = saved[`admin.${k}`];
    delete global.mp;
  });

  it('is registered as /staffdisguise and /sd', () => {
    assert.deepStrictEqual(disguise.commandDefs()[0].name, ['/staffdisguise', '/sd']);
  });

  it('is refused without the permission and places nothing', async () => {
    const r = await disguise.setDisguise(PLAYER, 'wolf');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(global.mp.placed.length, 0);
    assert.strictEqual(disguise.isDisguised(PLAYER), false);
  });

  it('prefers the exact name over partial matches ("wolf" is not "Wolf Spirit")', async () => {
    const r = await disguise.setDisguise(STAFF, 'Wolf');
    assert.deepStrictEqual(r, { ok: true, on: true, name: 'Wolf', warnings: [] });
    assert.strictEqual(global.mp.placed[0][1], WOLF.baseId);
  });

  it('understands names with a space ("brown bear")', async () => {
    const r = await disguise.setDisguise(STAFF, '  brown   bear ');
    assert.strictEqual(r.name, 'Brown Bear');
  });

  it('hides the body, shows the creature name and audits it', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    assert.strictEqual(global.mp.get(STAFF, 'obStaffDisguise'), true);
    assert.strictEqual(disguise.nameFor(STAFF), 'Wolf');
    assert.strictEqual(audit[0][2], 'staff:disguiseOn');
  });

  it('locks the creature down so its AI cannot fight or wander', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    assert.strictEqual(global.mp.get(global.mp.placed[0][0], 'obDisguiseShell'), STAFF);
  });

  it('keeps the creature and says so when a property is missing on the server', async () => {
    const realSet = global.mp.set;
    global.mp.set = (id, k, v) => { if (k === 'obDisguiseShell') throw new Error("Property 'obDisguiseShell' doesn't exist"); return realSet(id, k, v); };
    const r = await disguise.setDisguise(STAFF, 'wolf');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(global.mp.destroyed.length, 0);
    assert.strictEqual(disguise.isDisguised(STAFF), true);
    assert.strictEqual(r.warnings.length, 1);
    assert.match(r.warnings[0], /creature lock flag/);
  });

  it('creates its own properties the first time /sd runs, and only once', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    await disguise.setDisguise(STAFF, 'brown bear');
    assert.deepStrictEqual(global.mp.made.map((m) => m[1]), ['obStaffDisguise', 'obDisguiseShell', 'obDisguiseLoop']);
  });

  it('says so and places nothing when the properties cannot be made', async () => {
    global.mp.makeProperty = () => { throw new Error('boom'); };
    const r = await disguise.setDisguise(STAFF, 'wolf');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /boom/);
    assert.strictEqual(global.mp.placed.length, 0);
  });

  it('clears a hide flag left over from before a restart, but not a live disguise', async () => {
    global.mp.set(STAFF, 'obStaffDisguise', true);
    assert.strictEqual(disguise.clearStale(STAFF), true);
    assert.strictEqual(global.mp.get(STAFF, 'obStaffDisguise'), false);
    assert.strictEqual(disguise.clearStale(STAFF), false);
    await disguise.setDisguise(STAFF, 'wolf');
    assert.strictEqual(disguise.clearStale(STAFF), false);
    assert.strictEqual(global.mp.get(STAFF, 'obStaffDisguise'), true);
  });

  it('the client loop snippets are valid JavaScript', () => {
    for (const code of [disguise.UPDATE_OWNER, disguise.UPDATE_NEIGHBOR, disguise.UPDATE_SHELL, disguise.DISGUISE_LOOP_SNIPPET]) {
      assert.doesNotThrow(() => new Function('ctx', code));
    }
  });

  it('moves the creature to the staff position and cell but never writes its rotation', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    const creature = global.mp.placed[0][0];
    const rotBefore = global.mp.get(creature, 'locationalData').rot;
    global.mp.set(STAFF, 'locationalData', { pos: [9, 9, 9], rot: [0, 0, 180], cellOrWorldDesc: 'other' });
    disguise._tick();
    const after = global.mp.get(creature, 'locationalData');
    assert.deepStrictEqual(after.pos, [9, 9, 9]);
    assert.strictEqual(after.cellOrWorldDesc, 'other');
    assert.deepStrictEqual(after.rot, rotBefore);
  });

  it('ends when the staff member has no position any more', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    global.mp.set(STAFF, 'locationalData', null);
    disguise._tick();
    assert.strictEqual(disguise.isDisguised(STAFF), false);
  });

  it('ends by itself when the creature dies', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    global.mp.set(global.mp.placed[0][0], 'isDead', true);
    disguise._tick();
    assert.strictEqual(disguise.isDisguised(STAFF), false);
    assert.strictEqual(global.mp.get(STAFF, 'obStaffDisguise'), false);
  });

  it('/sd with nothing after it takes the disguise off and removes the creature', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    const r = await disguise.setDisguise(STAFF, '');
    assert.deepStrictEqual(r, { ok: true, on: false });
    assert.deepStrictEqual(global.mp.destroyed, [global.mp.placed[0][0]]);
    assert.strictEqual(global.mp.get(STAFF, 'obStaffDisguise'), false);
    assert.strictEqual(disguise.nameFor(STAFF), null);
  });

  it('changing creature removes the old one', async () => {
    await disguise.setDisguise(STAFF, 'wolf');
    await disguise.setDisguise(STAFF, 'brown bear');
    assert.strictEqual(global.mp.destroyed.length, 1);
    assert.strictEqual(disguise.nameFor(STAFF), 'Brown Bear');
  });

  it('"/sd off" when not disguised explains instead of failing silently', async () => {
    const r = await disguise.setDisguise(STAFF, 'off');
    assert.strictEqual(r.ok, false);
  });

  it('suggests names when nothing matches exactly', async () => {
    const r = await disguise.setDisguise(STAFF, 'bear');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /Brown Bear/);
    assert.strictEqual(global.mp.placed.length, 0);
  });

  it('rejects odd input without searching', async () => {
    let searched = false;
    disguise._setResolver(async () => { searched = true; return []; });
    const r = await disguise.setDisguise(STAFF, 'wolf; drop table');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(searched, false);
  });
});