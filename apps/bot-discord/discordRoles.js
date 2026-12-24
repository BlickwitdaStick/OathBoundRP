/**
 * discordRoles.js
 *
 * What each role of the OATHBOUND Discord gives in the game. This list comes
 * before STAFF_ROLE_MAP, MEMBER_ROLE_MAP and WHITELIST_ROLE_IDS in the .env;
 * those still work for roles that are not listed here.
 *
 *   staff        game rank (skymp/gamemode/admin-service.js ROLE_PERMISSIONS)
 *   member       tester (full staff tools) | applicant (may join, Bruma only)
 *   whitelisted  may travel in Skyrim and Bruma
 *
 * Every staff and tester role is whitelisted too.
 */
const ROLES = Object.freeze([
  { id: '1573723345122238676', name: 'Founder', staff: 'owner' },
  { id: '1582971633474478080', name: 'Councilor', staff: 'councilor' },
  { id: '1574603287737401414', name: 'Head Staff', staff: 'councilor' },
  { id: '1581241835714777149', name: 'Roleplay Lead', staff: 'councilor' },
  { id: '1581806566456295504', name: 'Lore Master', staff: 'councilor' },
  { id: '1549808495216566322', name: 'Staff', staff: 'admin' },
  { id: '1581741129190215780', name: 'Senior Dev', staff: 'admin' },
  { id: '1581741230390255827', name: 'Event Team', staff: 'admin' },
  { id: '1580285290918969384', name: 'Lore Team', staff: 'admin' },
  { id: '1578631587413626940', name: 'Junior Dev', staff: 'admin' },
  { id: '1580381720262213804', name: 'Jarl', staff: 'admin' },
  { id: '1585130796380069889', name: 'Count', staff: 'admin' },
  { id: '1574603579744845824', name: 'Tester', member: 'tester' },
  { id: '1585129560410951773', name: 'Organization Lead', whitelisted: true },
  { id: '1549808282561159168', name: 'Whitelisted', whitelisted: true },
  { id: '1574603949447848169', name: 'Applicant', member: 'applicant' }
]);

/** The .env maps with the roles above put over them. */
function withKnownRoles({ whitelistRoleIds = [], staffRoleMap = new Map(), memberRoleMap = new Map() } = {}, roles = ROLES) {
  const out = {
    whitelistRoleIds: new Set(whitelistRoleIds),
    staffRoleMap: new Map(staffRoleMap),
    memberRoleMap: new Map(memberRoleMap)
  };
  for (const r of roles) {
    out.staffRoleMap.delete(r.id);
    out.memberRoleMap.delete(r.id);
    out.whitelistRoleIds.delete(r.id);
    if (r.staff) out.staffRoleMap.set(r.id, r.staff);
    if (r.member) out.memberRoleMap.set(r.id, r.member);
    if (r.whitelisted) out.whitelistRoleIds.add(r.id);
  }
  return out;
}

module.exports = { ROLES, withKnownRoles };
