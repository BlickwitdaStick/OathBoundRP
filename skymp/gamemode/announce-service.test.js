'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

const commands = require('./commands');
const admin = require('./admin-service');
const announce = require('./announce-service');

const STAFF = 0xff000001;
const PLAYER = 0xff000002;
const OTHER = 0xff000003;

function fakeMp() {
  const props = new Map();
  return {
    props,
    get: (id, k) => props.get(`${id}:${k}`),
    set: (id, k, v) => props.set(`${id}:${k}`, v)
  };
}

describe('announce service', () => {
  const saved = {};
  let notes; let audit;

  beforeEach(() => {
    notes = []; audit = [];
    global.mp = fakeMp();
    for (const k of ['getActiveCharacterData', 'sendNotification', 'listActiveActorIds']) saved[k] = commands[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) saved[`admin.${k}`] = admin[k];
    commands.getActiveCharacterData = (id) => (id === STAFF ? { characterId: 1, accountId: 10, charNumber: 1 } : null);
    commands.sendNotification = (id, text) => notes.push([id, text]);
    commands.listActiveActorIds = () => [STAFF, PLAYER, OTHER];
    admin.hasPermission = (id, p) => p === 'announce' && id === STAFF;
    admin.auditLog = async (...a) => { audit.push(a); };
    admin.getRole = () => 'admin';
  });

  afterEach(() => {
    for (const k of ['getActiveCharacterData', 'sendNotification', 'listActiveActorIds']) commands[k] = saved[k];
    for (const k of ['hasPermission', 'auditLog', 'getRole']) admin[k] = saved[`admin.${k}`];
    delete global.mp;
  });

  const lastMessage = (id) => {
    const v = global.mp.get(id, 'browserModal');
    return v && v.messages[v.messages.length - 1];
  };

  it('sanitizeText strips control characters, collapses spaces and caps the length', () => {
    assert.strictEqual(announce.sanitizeText('  hello\n\tthere   world \u0007 '), 'hello there world');
    assert.strictEqual(announce.sanitizeText(undefined), '');
    assert.strictEqual(announce.sanitizeText('a'.repeat(1000)).length, announce.MAX_LENGTH);
  });

  it('formatAnnouncement puts the prefix in front', () => {
    assert.strictEqual(announce.formatAnnouncement('Restart soon'), '[Announcement] Restart soon');
  });

  it('reaches every online player with the announcement type', async () => {
    const r = await announce.announce(STAFF, 'Restart in 10 minutes');
    assert.deepStrictEqual({ ok: r.ok, delivered: r.delivered }, { ok: true, delivered: 3 });
    for (const id of [STAFF, PLAYER, OTHER]) {
      const m = lastMessage(id);
      assert.strictEqual(m.type, 'toast');
      assert.strictEqual(m.data.style, 'announcement');
      assert.strictEqual(m.data.message, '[Announcement] Restart in 10 minutes');
    }
  });

  it('writes an audit entry', async () => {
    await announce.announce(STAFF, 'Hello');
    assert.strictEqual(audit.length, 1);
    assert.strictEqual(audit[0][2], 'staff:announce');
    assert.match(audit[0][3], /text=Hello/);
  });

  it('refuses someone without the permission and sends nothing', async () => {
    const r = await announce.announce(PLAYER, 'Free gold for all');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /Permission denied/);
    assert.strictEqual(lastMessage(STAFF), undefined);
    assert.strictEqual(audit.length, 0);
  });

  it('refuses an empty message with the usage line', async () => {
    const r = await announce.announce(STAFF, '   ');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /Usage: \/announce/);
  });

  it('/announce confirms to the sender how many players it reached', async () => {
    const [def] = announce.commandDefs();
    assert.deepStrictEqual(def.name, ['/announce']);
    await def.handler(STAFF, 'Server news');
    assert.deepStrictEqual(notes, [[STAFF, 'Announcement sent to 3 players.']]);
  });

  it('/announce tells a non-staff player they cannot', async () => {
    const [def] = announce.commandDefs();
    await def.handler(PLAYER, 'hi');
    assert.strictEqual(notes.length, 1);
    assert.match(notes[0][1], /Permission denied/);
  });
});