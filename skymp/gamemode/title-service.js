/**
 * Titles: what other players see over a character before and after an
 * introduction.
 *
 *   title, introduced      (Jarl of Whiterun) Ingrid Stone-Arm
 *   title, not introduced  (Jarl of Whiterun)
 *   no title, introduced   Ingrid Stone-Arm
 *   no title, a stranger   Stranger
 *
 * A character picks one title from what they hold: an Advisor seat, a rank in a
 * holdstone organization ("Jarl of Whiterun"), or a skill they have at
 * Apprentice or better ("Master Hunter", "Expert Swordsman"). The pick is stored
 * as a reference in `characters.title` (migration v50) and turned into text when
 * shown, so losing the rank or setting the skill aside takes the title away.
 */

const skills = require('./core/skills');
const parcelLocks = require('./core/parcel-locks');

const MODULE_ID = 'titles';
const MIN_SKILL_TIER = 'apprentice';
const REFRESH_MS = 30 * 1000;

/** Title words for the non-profession skills. Professions use their practitioner name. */
const SKILL_TITLES = Object.freeze({
  one_handed: 'Swordsman',
  two_handed: 'Greatswordsman',
  archery: 'Archer',
  block: 'Shieldbearer',
  dual_wielding: 'Duelist',
  unarmed: 'Brawler',
  heavy_armor: 'Ironclad',
  light_armor: 'Skirmisher',
  mage_armor: 'Spellward',
  stealth: 'Stalker',
  athletics: 'Runner',
  acrobatics: 'Acrobat',
  alteration: 'Transmuter',
  restoration: 'Healer',
  destruction: 'Evoker',
  illusion: 'Illusionist',
  conjuration: 'Conjurer',
  innkeeper: 'Innkeeper'
});

let _deps = null;
/** characterId → { ref, text, at } */
const _cache = new Map();
const _loading = new Map();
let _timer = null;
let _warnedColumn = false;

function configure(deps) {
  _deps = { ...(_deps || {}), ...deps };
}

function deps() {
  if (!_deps) {
    _deps = {
      db: require('./database'),
      commands: require('./commands'),
      identity: require('./identity-service'),
      holdstone: require('./holdstone-service'),
      skillsService: require('./skills-service'),
      now: () => Date.now(),
      logger: console
    };
  }
  return _deps;
}

function skillTitleText(skill, tierName) {
  const word = SKILL_TITLES[skill.code] || skill.practitioner || null;
  return word ? `${tierName} ${word}` : `${tierName} of ${skill.name}`;
}

/** Every title the character holds right now: [{ ref, text }]. */
async function optionsFor(characterId) {
  const d = deps();
  const out = [];
  const index = d.holdstone.getIndex();
  if (index) {
    const advised = index.advisors && index.advisors.get(characterId);
    if (advised) {
      const org = index.orgs.get(advised);
      out.push({ ref: 'advisor', text: `Advisor of ${org ? org.name : advised}` });
    }
    for (const m of parcelLocks.membershipsOf(index, characterId)) {
      out.push({ ref: `stone:${m.org.id}`, text: `${m.rank.name} of ${m.org.name}` });
    }
  }
  const minIndex = skills.TIERS.findIndex(t => t.key === MIN_SKILL_TIER);
  for (const skill of skills.SKILLS) {
    let level = 0;
    try { level = await d.skillsService.skillLevel(characterId, skill.code); } catch { level = 0; }
    if (!level) continue;
    const tier = skills.tierOf(level);
    if (skills.TIERS.indexOf(tier) < minIndex) continue;
    out.push({ ref: `skill:${skill.code}`, text: skillTitleText(skill, tier.name) });
  }
  return out;
}

async function storedRef(characterId) {
  try {
    const rows = await deps().db.query('SELECT title FROM characters WHERE id = ?', [characterId]);
    return rows && rows[0] && rows[0].title ? String(rows[0].title) : null;
  } catch (err) {
    if (!_warnedColumn) {
      _warnedColumn = true;
      deps().logger.error('[titles] Could not read characters.title (run migration v50):', err.message);
    }
    return null;
  }
}

/** Reads the stored pick and resolves it to text; a title no longer held shows nothing. */
async function refresh(characterId) {
  if (!Number.isSafeInteger(characterId)) return null;
  if (_loading.has(characterId)) return _loading.get(characterId);
  const job = (async () => {
    const ref = await storedRef(characterId);
    let text = null;
    if (ref) {
      const held = (await optionsFor(characterId)).find(o => o.ref === ref);
      text = held ? held.text : null;
    }
    const entry = { ref, text, at: deps().now() };
    _cache.set(characterId, entry);
    return entry;
  })().finally(() => _loading.delete(characterId));
  _loading.set(characterId, job);
  return job;
}

/** The resolved title text, or null. Sync: reads the cache, asks for a refresh when stale. */
function titleOf(characterId) {
  const entry = _cache.get(characterId);
  if (!entry || deps().now() - entry.at > REFRESH_MS) {
    refresh(characterId).catch(err => deps().logger.error('[titles] refresh failed:', err.message));
  }
  return entry ? entry.text : null;
}

/**
 * What `observer` sees for `target` (both active-character records).
 * Self: own full name.
 */
function labelFor(observer, target) {
  const d = deps();
  if (!target) return d.identity.UNKNOWN_NAME;
  if (observer && observer.characterId === target.characterId) return d.identity.getCharacterFullName(target);
  const name = d.identity.getDisplayName(observer, target);
  const known = name && name !== d.identity.UNKNOWN_NAME;
  const title = titleOf(target.characterId);
  if (title && known) return `(${title}) ${name}`;
  if (title) return `(${title})`;
  return known ? name : d.identity.UNKNOWN_NAME;
}

/** @returns {Promise<{ok:boolean, text?:string|null, message?:string}>} */
async function setTitle(characterId, ref) {
  const d = deps();
  let text = null;
  if (ref) {
    const held = (await optionsFor(characterId)).find(o => o.ref === ref);
    if (!held) return { ok: false, message: 'You do not hold that title.' };
    text = held.text;
  }
  try {
    await d.db.query('UPDATE characters SET title = ? WHERE id = ?', [ref || null, characterId]);
  } catch (err) {
    d.logger.error('[titles] Could not save a title:', err.message);
    return { ok: false, message: 'Could not save your title. Try again later.' };
  }
  _cache.set(characterId, { ref: ref || null, text, at: d.now() });
  return { ok: true, text };
}

/** For the F2 panel: { current, options }, or null while the module is off. */
async function panelData(characterId) {
  if (!_timer) return null;
  const entry = await refresh(characterId);
  return { current: entry && entry.text ? entry.ref : null, options: await optionsFor(characterId) };
}

async function cmdTitle(actorId, args) {
  const d = deps();
  const character = d.commands.getActiveCharacterData(actorId);
  if (!character) return;
  const say = (m) => d.commands.sendNotification(actorId, m);
  const arg = String(args || '').trim().toLowerCase();
  const options = await optionsFor(character.characterId);

  if (!arg) {
    const current = (await refresh(character.characterId)).text;
    if (!options.length) {
      say('You hold no titles yet. Ranks in a holdstone and skills at Apprentice or better give titles.');
      return;
    }
    say(`Title: ${current || 'none'}. ` + options.map((o, i) => `${i + 1}) ${o.text}`).join('  ') + '  — /title <number> or /title none');
    return;
  }
  if (arg === 'none' || arg === 'off') {
    const r = await setTitle(character.characterId, null);
    say(r.ok ? 'You no longer show a title.' : r.message);
    return;
  }
  const n = Number(arg);
  const pick = Number.isInteger(n) && n >= 1 && n <= options.length ? options[n - 1] : null;
  if (!pick) {
    say('Use /title to see your titles, then /title <number>.');
    return;
  }
  const r = await setTitle(character.characterId, pick.ref);
  say(r.ok ? `Others now see you as (${r.text}).` : r.message);
}

function commandDefs() {
  const wrap = (fn) => (actorId, args) => Promise.resolve(fn(actorId, args)).catch((err) => {
    deps().logger.error('[titles] command failed:', err.message);
    deps().commands.sendNotification(actorId, 'Could not complete that. Check the server log.');
  });
  return [
    { name: '/title', handler: wrap(cmdTitle), description: 'Pick the title others see over you', usage: '/title [number | none]' }
  ];
}

function initialize() {
  if (_timer) return;
  _timer = setInterval(() => {
    const d = deps();
    for (const actorId of d.commands.listActiveActorIds()) {
      const c = d.commands.getActiveCharacterData(actorId);
      if (c) refresh(c.characterId).catch(() => {});
    }
  }, REFRESH_MS);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  _cache.clear();
}

function _resetForTest() {
  shutdown();
  _loading.clear();
  _deps = null;
  _warnedColumn = false;
}

module.exports = {
  MODULE_ID,
  SKILL_TITLES,
  configure,
  optionsFor,
  refresh,
  titleOf,
  labelFor,
  setTitle,
  panelData,
  commandDefs,
  initialize,
  shutdown,
  _resetForTest
};
