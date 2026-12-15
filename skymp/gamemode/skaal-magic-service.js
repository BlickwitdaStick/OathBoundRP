'use strict';

const rules = require('./core/skaal-magic');

const MODULE_ID = 'skaal_magic';
const PROPERTY = 'skaalMagic';
const PERMISSION = 'manage_skills';
const TICK_MS = 5000;

// Re-adds what the server allows and drops shaman spells from anywhere else
// (Triumvirate tomes sold or looted), every few seconds on the owner's client.
const UPDATE_OWNER_SNIPPET = `
  var obV = ctx.value;
  if (!obV || !obV.all || !ctx.sp || !ctx.sp.Game) return;
  ctx.state.obSkaal = ctx.state.obSkaal || { at: 0, sentAt: null };
  var obNow = Date.now();
  if (obV.sentAt === ctx.state.obSkaal.sentAt && obNow - ctx.state.obSkaal.at < 3000) return;
  ctx.state.obSkaal.at = obNow;
  ctx.state.obSkaal.sentAt = obV.sentAt;
  var obPlayer = ctx.sp.Game.getPlayer();
  if (!obPlayer) return;
  var obAllowed = {};
  for (var obI = 0; obI < obV.allowed.length; obI++) obAllowed[obV.allowed[obI]] = true;
  for (var obJ = 0; obJ < obV.all.length; obJ++) {
    try {
      var obSpell = ctx.sp.Spell.from(ctx.sp.Game.getFormEx(obV.all[obJ]));
      if (!obSpell) continue;
      var obHas = obPlayer.hasSpell(obSpell);
      if (obAllowed[obV.all[obJ]] && !obHas) obPlayer.addSpell(obSpell, false);
      else if (!obAllowed[obV.all[obJ]] && obHas) obPlayer.removeSpell(obSpell);
    } catch (e) {}
  }
`;

let _deps = null;
let _timer = null;
/** code → runtime form id */
let _ids = new Map();
let _codeById = new Map();
/** characterId → Set<spell code> */
const _known = new Map();
/** characterId → ms of the last lesson they gave / received */
const _lastTaught = new Map();
const _lastLearned = new Map();
/** actorId → characterId, synced this session */
const _synced = new Map();
const _loading = new Set();
/** student characterId → { teacherCharacterId, spellCode, expiresAt } */
const _offers = new Map();

function _defaultDeps() {
  return {
    db: require('./database'),
    commands: require('./commands'),
    admin: require('./admin-service'),
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    rankKeyOf: (characterId) => {
      try {
        const rank = require('./holdstone-service').wearContext(characterId).rankIn(rules.ORG_ID);
        return rank ? rank.key : null;
      } catch { return null; }
    },
    skills: require('./skills-service'),
    displayName: (viewer, target) => require('./identity-service').getDisplayName(viewer, target),
    inRange: (a, b) => require('./core/range-utils').assertRange(a, b, rules.TEACH_RANGE).ok,
    now: () => Date.now(),
    logger: console
  };
}

function configure(overrides = {}) {
  _deps = { ...(_deps || _defaultDeps()), ...overrides };
  return _deps;
}

function deps() {
  return _deps || configure();
}

// ─── Spell ids ───────────────────────────────────────────────────────────────

function resolveIds() {
  const api = deps().mp();
  _ids = new Map();
  _codeById = new Map();
  if (!api || typeof api.getIdFromDesc !== 'function') return;
  const missing = [];
  for (const s of rules.SPELLS) {
    let id = null;
    try { id = api.getIdFromDesc(s.desc); } catch { id = null; }
    if (Number.isInteger(id) && id > 0) {
      _ids.set(s.code, id >>> 0);
      _codeById.set(id >>> 0, s.code);
    } else {
      missing.push(s.name);
    }
  }
  if (missing.length) deps().logger.warn(`[skaal] ${missing.length} shaman spells not found (${rules.PLUGIN} in the load order?): ${missing.join(', ')}`);
}

function setSpellIds(map) {
  _ids = new Map(Object.entries(map).map(([code, id]) => [code, id >>> 0]));
  _codeById = new Map([..._ids].map(([code, id]) => [id, code]));
}

function isShamanSpell(formId) {
  return _codeById.has(Number(formId) >>> 0);
}

// ─── State ───────────────────────────────────────────────────────────────────

function _ms(value) {
  if (value == null) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

async function loadKnown(characterId) {
  const { db } = deps();
  const [rows, taught] = await Promise.all([
    db.query('SELECT spell_code, taught_by, learned_at FROM skaal_spells WHERE character_id = ?', [characterId]),
    db.query('SELECT MAX(learned_at) AS at FROM skaal_spells WHERE taught_by = ?', [characterId])
  ]);
  const list = Array.isArray(rows) ? rows : [];
  _known.set(characterId, new Set(list.map(r => r.spell_code).filter(code => rules.getSpell(code))));
  const learned = list.filter(r => r.taught_by != null).map(r => _ms(r.learned_at)).filter(Number.isFinite);
  if (learned.length) _lastLearned.set(characterId, Math.max(...learned));
  const at = Array.isArray(taught) && taught[0] ? _ms(taught[0].at) : null;
  if (at) _lastTaught.set(characterId, at);
  return _known.get(characterId);
}

function knownOf(characterId) {
  return _known.get(characterId) || new Set();
}

function standingFor(characterId) {
  return { rankKey: deps().rankKeyOf(characterId), known: knownOf(characterId) };
}

/**
 * Staff testing without the Skaal: characterId → highest tier index (0-4).
 * Shaman cap and spells up to that tier until staff end it or the server
 * restarts. Nothing is written: ending it leaves only what their rank gives.
 */
const _testShamans = new Map();

/** Shamanism cap for skills-service (0 = closed). */
function capOf(characterId) {
  const cap = rules.capFor(standingFor(characterId));
  return _testShamans.has(characterId) ? Math.max(cap, rules.CAPS.shaman) : cap;
}

function entitledOf(characterId) {
  const held = rules.entitled(standingFor(characterId));
  if (_testShamans.has(characterId)) {
    const top = _testShamans.get(characterId);
    const tiers = require('./core/skills').TIERS.map(t => t.key);
    for (const sp of rules.SPELLS) if (tiers.indexOf(sp.tier) <= top) held.add(sp.code);
  }
  return held;
}

/** Turns the staff test on (up to a tier index) or off (null). Returns the spells it gives. */
async function setTestShaman(characterId, topTier) {
  if (topTier == null) _testShamans.delete(characterId);
  else _testShamans.set(characterId, Math.max(0, Math.min(4, Number(topTier) || 0)));
  if (!_known.has(characterId)) await loadKnown(characterId);
  await refreshCharacter(characterId);
  const held = entitledOf(characterId);
  return rules.SPELLS.filter(sp => held.has(sp.code)).map(sp => sp.name);
}

function isTestShaman(characterId) {
  return _testShamans.has(characterId);
}

// ─── Granting ────────────────────────────────────────────────────────────────

function syncSpells(actorId, characterId) {
  const api = deps().mp();
  if (!api || !actorId || !_ids.size) return;
  const allowed = entitledOf(characterId);
  const self = { type: 'form', desc: api.getDescFromId(actorId) };
  for (const [code, id] of _ids) {
    try {
      const spellRef = { type: 'espm', desc: api.getDescFromId(id) };
      if (allowed.has(code)) api.callPapyrusFunction('method', 'Actor', 'AddSpell', self, [spellRef, false]);
      else api.callPapyrusFunction('method', 'Actor', 'RemoveSpell', self, [spellRef]);
    } catch (err) {
      deps().logger.error(`[skaal] Could not update ${code} on 0x${actorId.toString(16)}:`, err.message);
    }
  }
  if (typeof api.set === 'function') {
    try {
      api.set(actorId, PROPERTY, {
        sentAt: deps().now(),
        allowed: [...allowed].map(code => _ids.get(code)).filter(Boolean),
        all: [..._ids.values()]
      });
    } catch (err) {
      deps().logger.error('[skaal] Could not send spell list:', err.message);
    }
  }
}

/** Spells and Shamanism cap again, after a lesson or a rank change. */
async function refreshCharacter(characterId) {
  const actorId = actorOf(characterId);
  if (actorId) syncSpells(actorId, characterId);
  try { await deps().skills.refreshShamanism(characterId); } catch (err) { deps().logger.error('[skaal] Shamanism refresh failed:', err.message); }
}

function onRankChanged(characterId) {
  if (!_known.has(characterId)) return;
  refreshCharacter(characterId).catch(() => {});
}

// ─── Players ─────────────────────────────────────────────────────────────────

function actorOf(characterId) {
  const { commands } = deps();
  return typeof commands.getActiveActorByCharacterId === 'function' ? commands.getActiveActorByCharacterId(characterId) : null;
}

function characterOf(actorId) {
  const { commands } = deps();
  const data = typeof commands.getActiveCharacterData === 'function' ? commands.getActiveCharacterData(actorId) : null;
  return data && Number.isInteger(data.characterId) ? data : null;
}

function say(actorId, message) {
  const { commands } = deps();
  if (actorId && typeof commands.sendNotification === 'function') commands.sendNotification(actorId, message);
}

/** How `viewerActorId` knows `actorId` (a stranger stays a stranger). */
function nameOf(actorId, viewerActorId) {
  try {
    return deps().displayName(characterOf(viewerActorId), characterOf(actorId)) || 'Someone';
  } catch { return 'Someone'; }
}

async function tick() {
  const { commands } = deps();
  const now = deps().now();
  for (const [studentId, offer] of _offers) if (offer.expiresAt <= now) _offers.delete(studentId);
  if (typeof commands.listActiveActorIds !== 'function') return;
  const present = new Set(commands.listActiveActorIds());
  for (const [actorId, characterId] of _synced) {
    const data = present.has(actorId) ? characterOf(actorId) : null;
    if (!data || data.characterId !== characterId) {
      _synced.delete(actorId);
      _known.delete(characterId);
      _offers.delete(characterId);
    }
  }
  for (const actorId of present) {
    if (_synced.has(actorId) || _loading.has(actorId)) continue;
    const data = characterOf(actorId);
    if (!data) continue;
    _loading.add(actorId);
    try {
      await loadKnown(data.characterId);
      _synced.set(actorId, data.characterId);
      await refreshCharacter(data.characterId);
    } catch (err) {
      deps().logger.error(`[skaal] Could not load spells for character ${data.characterId}:`, err.message);
    } finally {
      _loading.delete(actorId);
    }
  }
}

// ─── Lessons ─────────────────────────────────────────────────────────────────

async function studentView(characterId) {
  let level = 0;
  try { level = await deps().skills.skillLevel(characterId, 'shamanism'); } catch { level = 0; }
  return { ...standingFor(characterId), level, lastAt: _lastLearned.get(characterId) || null };
}

async function offerLesson(teacherActorId, studentActorId, spellText) {
  const teacher = characterOf(teacherActorId);
  const student = studentActorId ? characterOf(studentActorId) : null;
  if (!teacher) return { ok: false, message: 'No active character.' };
  if (!student) return { ok: false, message: 'Usage: /skaalteach <player#> <spell>' };
  if (student.characterId === teacher.characterId) return { ok: false, message: 'You cannot teach yourself.' };
  const s = rules.findSpell(spellText);
  if (!s) return { ok: false, message: `Which spell? ${rules.SPELLS.map(x => x.name).join(', ')}.` };
  if (!deps().inRange(teacherActorId, studentActorId)) return { ok: false, message: 'Stand beside your student to teach.' };
  const check = rules.checkLesson({
    teacher: { ...standingFor(teacher.characterId), lastAt: _lastTaught.get(teacher.characterId) || null },
    student: await studentView(student.characterId),
    spell: s,
    now: deps().now()
  });
  if (!check.ok) return check;
  _offers.set(student.characterId, { teacherCharacterId: teacher.characterId, spellCode: s.code, expiresAt: deps().now() + rules.OFFER_TTL_MS });
  say(studentActorId, `${nameOf(teacherActorId, studentActorId)} offers to teach you ${s.name}. Type /skaalaccept within a minute.`);
  return { ok: true, message: `You offer to teach ${s.name}.` };
}

async function acceptLesson(studentActorId) {
  const student = characterOf(studentActorId);
  if (!student) return { ok: false, message: 'No active character.' };
  const offer = _offers.get(student.characterId);
  if (!offer || offer.expiresAt <= deps().now()) {
    _offers.delete(student.characterId);
    return { ok: false, message: 'No one is teaching you a spell right now.' };
  }
  _offers.delete(student.characterId);
  const teacherActorId = actorOf(offer.teacherCharacterId);
  if (!teacherActorId) return { ok: false, message: 'Your teacher is gone.' };
  if (!deps().inRange(teacherActorId, studentActorId)) return { ok: false, message: 'Your teacher must stand beside you.' };
  const s = rules.getSpell(offer.spellCode);
  const check = rules.checkLesson({
    teacher: { ...standingFor(offer.teacherCharacterId), lastAt: _lastTaught.get(offer.teacherCharacterId) || null },
    student: await studentView(student.characterId),
    spell: s,
    now: deps().now()
  });
  if (!check.ok) return check;
  await learn(student.characterId, s.code, offer.teacherCharacterId);
  const now = deps().now();
  _lastTaught.set(offer.teacherCharacterId, now);
  _lastLearned.set(student.characterId, now);
  say(teacherActorId, `${nameOf(studentActorId, teacherActorId)} has learned ${s.name}.`);
  return { ok: true, message: `You have learned ${s.name}.` };
}

async function learn(characterId, spellCode, taughtBy) {
  await deps().db.query(
    'INSERT IGNORE INTO skaal_spells (character_id, spell_code, taught_by) VALUES (?, ?, ?)',
    [characterId, spellCode, taughtBy]
  );
  if (!_known.has(characterId)) _known.set(characterId, new Set());
  _known.get(characterId).add(spellCode);
  await refreshCharacter(characterId);
}

async function forgetSpells(characterId, codes) {
  if (!codes.length) return;
  await deps().db.query(
    `DELETE FROM skaal_spells WHERE character_id = ? AND spell_code IN (${codes.map(() => '?').join(', ')})`,
    [characterId, ...codes]
  );
  const known = _known.get(characterId);
  if (known) for (const code of codes) known.delete(code);
  await refreshCharacter(characterId);
}

async function knownFor(characterId) {
  return _known.has(characterId) ? _known.get(characterId) : loadKnown(characterId);
}

function spellsArg(text) {
  if (String(text || '').trim().toLowerCase() === 'all') return rules.SPELLS;
  const s = rules.findSpell(text);
  return s ? [s] : null;
}

// ─── Commands ────────────────────────────────────────────────────────────────

function isStaff(actorId) {
  const { admin } = deps();
  return Boolean(admin && typeof admin.hasPermission === 'function' && admin.hasPermission(actorId, PERMISSION));
}

function parseTarget(args) {
  const parts = String(args || '').trim().split(/\s+/).filter(Boolean);
  const actorId = Number(parts[0]);
  return { actorId: Number.isFinite(actorId) ? actorId : null, rest: parts.slice(1).join(' ') };
}

function describe(characterId) {
  const standing = standingFor(characterId);
  const cap = rules.capFor(standing);
  const spells = rules.SPELLS.filter(s => rules.entitled(standing).has(s.code));
  const who = { shaman: 'the Shaman of the Skaal', kin: 'Skaal kin', outsider: 'not of the Skaal' }[rules.standingOf(standing.rankKey)];
  return [
    `Shamanism: ${cap ? `up to ${cap}` : 'closed'} (${who}).`,
    spells.length ? `Skaal spells: ${spells.map(s => `${s.name} (${rules.tierName(s)})`).join(', ')}.` : 'No Skaal spells.'
  ];
}

async function cmdSkaalMagic(actorId) {
  const data = characterOf(actorId);
  if (!data) return say(actorId, 'No active character.');
  await knownFor(data.characterId);
  for (const line of describe(data.characterId)) say(actorId, line);
}

async function cmdTeach(actorId, args) {
  const { actorId: target, rest } = parseTarget(args);
  const r = await offerLesson(actorId, target, rest);
  say(actorId, r.message);
}

async function cmdAccept(actorId) {
  const r = await acceptLesson(actorId);
  say(actorId, r.message);
}

async function cmdGrant(actorId, args) {
  if (!isStaff(actorId)) return say(actorId, 'Staff only.');
  const { actorId: target, rest } = parseTarget(args);
  const data = target ? characterOf(target) : null;
  const list = spellsArg(rest);
  if (!data || !list) return say(actorId, 'Usage: /skaalgrant <player#> <spell|all>');
  await knownFor(data.characterId);
  for (const s of list) {
    await deps().db.query('INSERT IGNORE INTO skaal_spells (character_id, spell_code, taught_by) VALUES (?, ?, NULL)', [data.characterId, s.code]);
    knownOf(data.characterId).add(s.code);
  }
  await refreshCharacter(data.characterId);
  const held = entitledOf(data.characterId);
  const blocked = list.filter(s => !held.has(s.code));
  say(actorId, `Granted ${list.length === 1 ? list[0].name : `${list.length} spells`}.${blocked.length ? ` Above their Shamanism cap for now: ${blocked.map(s => s.name).join(', ')}.` : ''}`);
}

async function cmdRevoke(actorId, args) {
  const me = characterOf(actorId);
  const staff = isStaff(actorId);
  if (!staff && !(me && rules.standingOf(deps().rankKeyOf(me.characterId)) === 'shaman')) {
    return say(actorId, 'Only the Shaman of the Skaal or staff can take a spell back.');
  }
  const { actorId: target, rest } = parseTarget(args);
  const data = target ? characterOf(target) : null;
  const list = spellsArg(rest);
  if (!data || !list) return say(actorId, 'Usage: /skaalrevoke <player#> <spell|all>');
  const known = await knownFor(data.characterId);
  const codes = list.map(s => s.code).filter(code => known.has(code));
  if (!codes.length) return say(actorId, 'They were not taught that.');
  await forgetSpells(data.characterId, codes);
  say(target, `You no longer hold ${codes.length === 1 ? rules.getSpell(codes[0]).name : `${codes.length} Skaal spells`}.`);
  say(actorId, `Took back ${codes.length} spell(s).`);
}

async function cmdOf(actorId, args) {
  if (!isStaff(actorId)) return say(actorId, 'Staff only.');
  const { actorId: target } = parseTarget(args);
  const data = target ? characterOf(target) : null;
  if (!data) return say(actorId, 'Usage: /skaalof <player#>');
  await knownFor(data.characterId);
  for (const line of describe(data.characterId)) say(actorId, line);
}

function commandDefs() {
  const wrap = (fn) => (actorId, args) => Promise.resolve(fn(actorId, args)).catch((err) => {
    deps().logger.error('[skaal] command failed:', err.message);
    say(actorId, 'Could not complete that. Check the server log.');
  });
  return [
    { name: '/skaalmagic', handler: wrap(cmdSkaalMagic), description: 'Your Skaal spells and Shamanism cap', usage: '/skaalmagic' },
    { name: '/skaalteach', handler: wrap(cmdTeach), description: 'Teach a Skaal spell to someone beside you', usage: '/skaalteach <player#> <spell>' },
    { name: '/skaalaccept', handler: wrap(cmdAccept), description: 'Accept the Skaal spell you are being taught', usage: '/skaalaccept' },
    { name: '/skaalrevoke', handler: wrap(cmdRevoke), description: 'Shaman or staff: take Skaal spells back', usage: '/skaalrevoke <player#> <spell|all>' },
    { name: '/skaalgrant', handler: wrap(cmdGrant), description: '[Staff] Give Skaal spells, no teacher needed', usage: '/skaalgrant <player#> <spell|all>' },
    { name: '/skaalof', handler: wrap(cmdOf), description: '[Staff] See a character\'s Skaal spells', usage: '/skaalof <player#>' }
  ];
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────

function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  resolveIds();
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => { tick().catch(err => d.logger.error('[skaal] tick failed:', err.message)); }, TICK_MS);
  d.logger.log(`[skaal] ${_ids.size}/${rules.SPELLS.length} shaman spells resolved.`);
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
}

function _resetForTest() {
  shutdown();
  _deps = null;
  _ids = new Map();
  _codeById = new Map();
  _known.clear();
  _lastTaught.clear();
  _lastLearned.clear();
  _synced.clear();
  _loading.clear();
  _offers.clear();
  _testShamans.clear();
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  UPDATE_OWNER_SNIPPET,
  configure,
  initialize,
  shutdown,
  commandDefs,
  setSpellIds,
  isShamanSpell,
  capOf,
  entitledOf,
  setTestShaman,
  isTestShaman,
  loadKnown,
  syncSpells,
  onRankChanged,
  offerLesson,
  acceptLesson,
  tick,
  _resetForTest
};
