const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DISCORD_NOTE, fetchMemberAccess, applyMemberAccess, syncDiscordAccess } = require('./discordAccess');

/** In-memory stand-in for the three tables the sync touches. */
function fakeDb({ approved = false, staff = null, member = null, memberTable = true } = {}) {
  const t = { apps: approved ? [{ status: 'approved' }] : [], staff, member, audit: [] };
  const norm = (sql) => sql.replace(/\s+/g, ' ').trim();
  return {
    t,
    db: async (sql) => {
      const s = norm(sql);
      if (s.startsWith('SELECT id FROM whitelist_applications')) return t.apps.filter((a) => a.status === 'approved').map((_, i) => ({ id: i + 1 }));
      if (s.startsWith('SELECT role, notes FROM staff_roles')) return t.staff ? [{ ...t.staff }] : [];
      if (s.startsWith('SELECT role, notes FROM account_member_roles')) {
        if (!memberTable) throw new Error("Table 'skymp_rp.account_member_roles' doesn't exist");
        return t.member ? [t.member] : [];
      }
      throw new Error('unexpected read: ' + s);
    },
    execute: async (sql, p) => {
      const s = norm(sql);
      if (s.startsWith('INSERT INTO whitelist_applications')) { t.apps.push({ status: 'approved', reviewed_by: 'discord' }); return [{}]; }
      if (s.startsWith('INSERT INTO staff_roles')) { t.staff = { role: p[1], notes: p[2] }; return [{}]; }
      if (s.startsWith('UPDATE staff_roles SET role')) { t.staff.role = p[0]; return [{}]; }
      if (s.startsWith('DELETE FROM staff_roles')) { t.staff = null; return [{}]; }
      if (s.startsWith('INSERT INTO account_member_roles')) { t.member = { role: p[1], notes: p[2] }; return [{}]; }
      if (s.startsWith('UPDATE account_member_roles SET role')) { t.member.role = p[0]; return [{}]; }
      if (s.startsWith('DELETE FROM account_member_roles')) { t.member = null; return [{}]; }
      if (s.startsWith('INSERT INTO audit_logs')) { t.audit.push(p[0]); return [{}]; }
      throw new Error('unexpected write: ' + s);
    }
  };
}

const access = (o) => ({ inGuild: true, whitelisted: false, staffRole: null, ...o });

test('the Discord whitelist role approves the account once, and says so in the audit log', async () => {
  const f = fakeDb();
  const r = await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ whitelisted: true }) });
  assert.deepEqual(r.changes, ['whitelisted']);
  assert.equal(f.t.apps.length, 1);
  assert.deepEqual(f.t.audit, ['whitelist:discord_grant']);
  const again = await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ whitelisted: true }) });
  assert.deepEqual(again.changes, []);
});

test('losing the whitelist role does not take the whitelist away', async () => {
  const f = fakeDb({ approved: true });
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ whitelisted: false }) });
  assert.equal(f.t.apps.length, 1);
});

test('a Discord staff role grants, changes and removes only rows the sync made', async () => {
  const f = fakeDb();
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ staffRole: 'moderator' }) });
  assert.deepEqual(f.t.staff, { role: 'moderator', notes: DISCORD_NOTE });
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ staffRole: 'admin' }) });
  assert.equal(f.t.staff.role, 'admin');
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ staffRole: null }) });
  assert.equal(f.t.staff, null);
  assert.deepEqual(f.t.audit, ['staff:discord_grant', 'staff:discord_change', 'staff:discord_revoke']);
});

test('leaving the Discord server removes a Discord-granted staff role', async () => {
  const f = fakeDb({ staff: { role: 'admin', notes: DISCORD_NOTE } });
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: { inGuild: false, whitelisted: false, staffRole: 'admin' } });
  assert.equal(f.t.staff, null);
});

test('a hand-set role is raised to a higher Discord one, never lowered or removed', async () => {
  const raised = fakeDb({ staff: { role: 'moderator', notes: null } });
  const r = await applyMemberAccess({ db: raised.db, execute: raised.execute, accountId: 5, access: access({ staffRole: 'admin' }) });
  assert.deepEqual(r.changes, ['staff:moderator->admin']);
  assert.equal(raised.t.staff.role, 'admin');

  const manual = fakeDb({ staff: { role: 'senior', notes: null } });
  await applyMemberAccess({ db: manual.db, execute: manual.execute, accountId: 5, access: access({ staffRole: null }) });
  await applyMemberAccess({ db: manual.db, execute: manual.execute, accountId: 5, access: access({ staffRole: 'admin' }) });
  assert.deepEqual(manual.t.staff, { role: 'senior', notes: null });

  const owner = fakeDb({ staff: { role: 'owner', notes: null } });
  await applyMemberAccess({ db: owner.db, execute: owner.execute, accountId: 1, access: { inGuild: false, whitelisted: false, staffRole: null } });
  assert.equal(owner.t.staff.role, 'owner');
  assert.deepEqual([...manual.t.audit, ...owner.t.audit], []);
});

test('the Founder role grants owner, and taking the role away removes it', async () => {
  const f = fakeDb();
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 9, access: access({ whitelisted: true, staffRole: 'owner' }) });
  assert.deepEqual(f.t.staff, { role: 'owner', notes: DISCORD_NOTE });
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 9, access: access({ whitelisted: true, staffRole: 'admin' }) });
  assert.equal(f.t.staff.role, 'admin');
});

test('bot unreachable or answering nonsense: nothing changes and sign-in carries on', async () => {
  const f = fakeDb({ staff: { role: 'admin', notes: DISCORD_NOTE } });
  const down = async () => { throw new Error('ECONNREFUSED'); };
  const r = await syncDiscordAccess({ db: f.db, execute: f.execute, accountId: 5, discordId: '123456789012345678', botUrl: 'http://bot', secret: 's', fetchImpl: down, logger: { log() {}, error() {} } });
  assert.deepEqual(r, { synced: false, changes: [] });
  assert.deepEqual(f.t.staff, { role: 'admin', notes: DISCORD_NOTE });

  const weird = async () => ({ ok: true, json: async () => ({ staffRole: 'owner' }) });
  assert.equal(await fetchMemberAccess({ botUrl: 'http://bot', secret: 's', discordId: '1', fetchImpl: weird }), null);
  const unknownRole = async () => ({ ok: true, json: async () => ({ inGuild: true, whitelisted: true, staffRole: 'god' }) });
  assert.deepEqual(await fetchMemberAccess({ botUrl: 'http://bot', secret: 's', discordId: '1', fetchImpl: unknownRole }),
    { inGuild: true, whitelisted: true, staffRole: null, memberRole: null }, 'only roles the game knows');
});

test('the request to the bot carries the internal secret and the id in the body', async () => {
  let seen = null;
  const spy = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ inGuild: true, whitelisted: false, staffRole: 'moderator' }) }; };
  const r = await fetchMemberAccess({ botUrl: 'http://bot:3002', secret: 'sekret', discordId: '123456789012345678', fetchImpl: spy });
  assert.equal(r.staffRole, 'moderator');
  assert.equal(seen.url, 'http://bot:3002/api/member-access');
  assert.equal(seen.init.headers['X-Internal-Secret'], 'sekret');
  assert.deepEqual(JSON.parse(seen.init.body), { discord_id: '123456789012345678' });
});

test('Discord councilor and tester roles are kept in account_member_roles like staff roles', async () => {
  const f = fakeDb();
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ memberRole: 'tester' }) });
  assert.deepEqual(f.t.member, { role: 'tester', notes: DISCORD_NOTE });
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ memberRole: 'councilor' }) });
  assert.equal(f.t.member.role, 'councilor');
  await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ memberRole: null }) });
  assert.equal(f.t.member, null);
  assert.deepEqual(f.t.audit, ['member:discord_grant', 'member:discord_change', 'member:discord_revoke']);

  const manual = fakeDb({ member: { role: 'councilor', notes: null } });
  await applyMemberAccess({ db: manual.db, execute: manual.execute, accountId: 5, access: access({ memberRole: null }) });
  assert.deepEqual(manual.t.member, { role: 'councilor', notes: null }, 'a role set by hand stays');

  const old = fakeDb({ member: { role: 'tester', notes: DISCORD_NOTE } });
  await applyMemberAccess({ db: old.db, execute: old.execute, accountId: 5, access: access({}) });
  assert.equal(old.t.member.role, 'tester', 'a bot that sends no memberRole changes nothing');
});

test('before migration v44 the member role is skipped and whitelist and staff still sync', async () => {
  const f = fakeDb({ memberTable: false });
  const r = await applyMemberAccess({ db: f.db, execute: f.execute, accountId: 5, access: access({ whitelisted: true, staffRole: 'moderator', memberRole: 'tester' }) });
  assert.equal(r.synced, true);
  assert.deepEqual(f.t.staff, { role: 'moderator', notes: DISCORD_NOTE });
  assert.equal(f.t.apps.length, 1);
});
