'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const commands = require('./commands');
const admin = require('./admin-service');
const teleport = require('./place-teleport-service');

const STAFF = 0xff000001;
const PLAYER = 0xff000002;

describe('teleport to places (/goto, /sendto, /places)', () => {
  const saved = {};
  let notes; let audit; let moved;

  beforeEach(() => {
    notes = []; audit = []; moved = [];
    global.mp = { set: (id, k, v) => moved.push([id, k, v]) };
    for (const k of ['getActiveCharacterData', 'sendNotification']) saved[k] = commands[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) saved[`admin.${k}`] = admin[k];
    commands.getActiveCharacterData = (id) => ({ [STAFF]: { characterId: 1, accountId: 10, charNumber: 1 }, [PLAYER]: { characterId: 2, accountId: 20, charNumber: 2 } }[id] || null);
    commands.sendNotification = (id, text) => notes.push([id, text]);
    admin.hasPermission = (id, p) => p === 'teleport' && id === STAFF;
    admin.auditLog = async (...a) => { audit.push(a); };
    admin.getRole = (id) => (id === STAFF ? 'admin' : null);
  });

  afterEach(() => {
    for (const k of ['getActiveCharacterData', 'sendNotification']) commands[k] = saved[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) admin[k] = saved[`admin.${k}`];
    delete global.mp;
  });

  const cmd = (name) => teleport.commandDefs().find((c) => c.name.includes(name));

  it('knows the holds, the DLC places and Bruma', () => {
    for (const name of ['Whiterun', 'Solitude', 'Riften', 'Windhelm', 'Markarth', 'Falkreath', 'Riverwood', 'Bruma', 'Raven Rock', 'Fort Dawnguard']) {
      assert.strictEqual(teleport.findPlace(name).place?.name, name, name);
    }
    const bruma = teleport.findPlace('bruma').place;
    assert.match(bruma.world, /:BSHeartland\.esm$/);
  });

  it('matches loosely, and lists the choices when a name is ambiguous', () => {
    assert.strictEqual(teleport.findPlace('bleak falls').place?.name, 'Bleak Falls Barrow');
    assert.strictEqual(teleport.findPlace('WHITERUN').place?.name, 'Whiterun');
    const fort = teleport.findPlace('fort');
    assert.ok(!fort.place && fort.matches.length > 1);
    assert.deepStrictEqual(teleport.findPlace('zzzz nowhere').matches, []);
  });

  it('/goto moves staff to the place, a little above the marker, and audits it', async () => {
    await cmd('/goto').handler(STAFF, 'whiterun');
    const [[id, key, loc]] = moved;
    const wr = teleport.findPlace('whiterun').place;
    assert.strictEqual(id, STAFF);
    assert.strictEqual(key, 'locationalData');
    assert.strictEqual(loc.cellOrWorldDesc, wr.world);
    assert.strictEqual(loc.pos[2], wr.pos[2] + 50);
    assert.ok(audit.some((a) => a[2] === 'staff:gotoPlace' && /Whiterun/.test(a[3])));
  });

  it('/goto is staff only', async () => {
    await cmd('/goto').handler(PLAYER, 'whiterun');
    assert.strictEqual(moved.length, 0);
    assert.ok(notes.some(([id, t]) => id === PLAYER && /Staff only/.test(t)));
  });

  it('/sendto takes the actor id the chat resolved from the player number', async () => {
    await cmd('/sendto').handler(STAFF, `0x${PLAYER.toString(16)} bruma`);
    assert.strictEqual(moved[0][0], PLAYER);
    assert.ok(notes.some(([id, t]) => id === PLAYER && /Bruma/.test(t)));
  });
});
