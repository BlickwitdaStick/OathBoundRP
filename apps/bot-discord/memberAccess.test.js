const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseStaffRoleMap, parseMemberRoleMap, staffRoleMapFromEnv, memberRoleMapFromEnv, whitelistRoleIdsFromEnv, accessFor } = require('./memberAccess');

// OATHBOUND's Discord roles.
const FOUNDER = '1573723345122238676';
const COUNCILOR = '1574603287737401414';
const STAFF = '1549808495216566322';
const MODERATOR = '1574603516217925843';
const ADVISOR = '1574603402141241535';
const TESTER = '1574603579744845824';
const SKYRIM_CITIZEN = '1574603661164679218';
const BRUMA_CITIZEN = '1574603775191027763';

const ENV = {
  STAFF_ROLE_MAP: `${FOUNDER}:owner,${COUNCILOR}:admin,${STAFF}:admin,${MODERATOR}:moderator`,
  WHITELIST_ROLE_IDS: `${SKYRIM_CITIZEN},${ADVISOR},${TESTER}`
};
const config = { staffRoleMap: staffRoleMapFromEnv(ENV).map, whitelistRoleIds: whitelistRoleIdsFromEnv(ENV).ids };

test('the staff role map reads roleId:role pairs and refuses unknown roles or bad ids', () => {
  const { map, errors } = parseStaffRoleMap(`${FOUNDER}:owner, ${MODERATOR}:moderator, ${STAFF}:god, nope:admin`);
  assert.deepEqual([...map], [[FOUNDER, 'owner'], [MODERATOR, 'moderator']]);
  assert.equal(errors.length, 2);
});

test('fallbacks: STAFF_ROLE_ID grants moderator, WHITELIST_ROLE_ID whitelists', () => {
  assert.deepEqual([...staffRoleMapFromEnv({ STAFF_ROLE_ID: MODERATOR }).map], [[MODERATOR, 'moderator']]);
  assert.equal(staffRoleMapFromEnv({}).map.size, 0);
  assert.deepEqual([...whitelistRoleIdsFromEnv({ WHITELIST_ROLE_ID: SKYRIM_CITIZEN }).ids], [SKYRIM_CITIZEN]);
  assert.deepEqual([...whitelistRoleIdsFromEnv({ WHITELIST_ROLE_ID: SKYRIM_CITIZEN, WHITELIST_ROLE_IDS: TESTER }).ids], [TESTER]);
});

test('OATHBOUND roles: Founder owner, Councilor and Staff admin, Moderator moderator', () => {
  assert.deepEqual(accessFor([FOUNDER], config), { whitelisted: true, staffRole: 'owner', memberRole: null });
  assert.deepEqual(accessFor([COUNCILOR], config), { whitelisted: true, staffRole: 'admin', memberRole: null });
  assert.deepEqual(accessFor([STAFF], config), { whitelisted: true, staffRole: 'admin', memberRole: null });
  assert.deepEqual(accessFor([MODERATOR], config), { whitelisted: true, staffRole: 'moderator', memberRole: null });
  assert.deepEqual(accessFor([MODERATOR, COUNCILOR, FOUNDER], config), { whitelisted: true, staffRole: 'owner', memberRole: null }, 'strongest wins');
});

test('OATHBOUND roles: Advisor, Tester and Skyrim Citizen play; Bruma Citizen does not', () => {
  for (const role of [ADVISOR, TESTER, SKYRIM_CITIZEN]) assert.deepEqual(accessFor([role], config), { whitelisted: true, staffRole: null, memberRole: null });
  assert.deepEqual(accessFor([BRUMA_CITIZEN], config), { whitelisted: false, staffRole: null, memberRole: null });
  assert.deepEqual(accessFor([], config), { whitelisted: false, staffRole: null, memberRole: null });
});

test('our Discord roles: the list in discordRoles.js wins over the .env, and roles only in the .env still work', () => {
  const { ROLES, withKnownRoles } = require('./discordRoles');
  const id = (name) => ROLES.find((r) => r.name === name).id;
  const cfg = withKnownRoles({ staffRoleMap: new Map([[id('Roleplay Lead'), 'senior'], ['1574603402141241535', 'advisor']]) });
  const of = (...names) => accessFor(names.map(id), cfg);
  for (const name of ['Head Staff', 'Lore Master', 'Roleplay Lead', 'Councilor']) assert.equal(of(name).staffRole, 'councilor', name);
  assert.equal(of('Founder', 'Tester').staffRole, 'owner');
  for (const name of ['Count', 'Jarl', 'Junior Dev', 'Lore Team', 'Event Team', 'Senior Dev', 'Staff']) assert.deepEqual(of(name), { whitelisted: true, staffRole: 'admin', memberRole: null }, name);
  assert.deepEqual(of('Tester'), { whitelisted: true, staffRole: null, memberRole: 'tester' });
  for (const name of ['Whitelisted', 'Organization Lead']) assert.deepEqual(of(name), { whitelisted: true, staffRole: null, memberRole: null }, name);
  assert.deepEqual(of('Applicant'), { whitelisted: false, staffRole: null, memberRole: 'applicant' });
  assert.equal(accessFor(['1574603402141241535'], cfg).staffRole, 'advisor');
});

test('member roles: MEMBER_ROLE_MAP gives tester; a councilor there is the councilor staff rank', () => {
  const env = { ...ENV, MEMBER_ROLE_MAP: `${COUNCILOR}:councilor,${TESTER}:tester` };
  const withMembers = { ...config, memberRoleMap: memberRoleMapFromEnv(env).map };
  assert.deepEqual(accessFor([COUNCILOR], withMembers), { whitelisted: true, staffRole: 'councilor', memberRole: null });
  assert.deepEqual(accessFor([TESTER], withMembers), { whitelisted: true, staffRole: null, memberRole: 'tester' });
  assert.deepEqual(accessFor([TESTER, COUNCILOR], withMembers), { whitelisted: true, staffRole: 'councilor', memberRole: 'tester' });
  assert.deepEqual(accessFor([SKYRIM_CITIZEN], withMembers).memberRole, null);
  assert.equal(memberRoleMapFromEnv({}).map.size, 0);
  const { map, errors } = parseMemberRoleMap(`${TESTER}:tester, ${STAFF}:admin`);
  assert.deepEqual([...map], [[TESTER, 'tester']]);
  assert.equal(errors.length, 1, 'staff roles do not belong in MEMBER_ROLE_MAP');
});

test('staff ranks: STAFF_ROLE_MAP takes all six, and the highest one wins', () => {
  const { map, errors } = parseStaffRoleMap(`${STAFF}:advisor,${COUNCILOR}:senior,${TESTER}:king`);
  assert.deepEqual([...map], [[STAFF, 'advisor'], [COUNCILOR, 'senior']]);
  assert.equal(errors.length, 1);
  assert.equal(accessFor([STAFF, COUNCILOR], { staffRoleMap: map }).staffRole, 'senior');
});
