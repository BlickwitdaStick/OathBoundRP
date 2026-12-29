'use strict';

/**
 * What the classes (core/classes.js) do in play. Which class a character has
 * is skills-service.js's business: it calls sync() with it on every change.
 *
 * The server asks `mp.onHitPower` how much of a hit, a spell or healing counts
 * before it lands; speed, magicka recovery and falls are the player's own game
 * (property obClass). A perk rests while the gear it is built on is off.
 *
 * There is one onHitPower and one owner of the speed, so broken limbs and
 * bleeding (first-aid-service.js) go through here too, with or without a class.
 */

const classes = require('./core/classes');
const gearTiers = require('./core/gear-tiers');
const deathEvents = require('./core/death-events');
const weaponHits = require('./core/weapon-hit-events');
const { KEYWORDS, createReader } = require('./core/spell-records');

const NAME = 'classes';
const PROPERTY = 'obClass';
const FISTS = 0x1f4;
const BODY_SLOT = 0x4;

const TICK_MS = 1000;
/** How long a hit given or taken makes two actors fight each other. */
const FIGHT_MS = 10000;
const RAGE_MS = 8000;
const RAGE_MAX = 4;
const CAST_MS = 10000;
const PUNCH_MS = 5000;
const NEAR = 700;
/** 70 units to a metre. */
const FAR = 1750;
/** cos: within 60 degrees of straight behind. */
const BEHIND = -0.5;

/** actorId -> { characterId, klass, maxMagicka, foes, rage, rageAt, castAt, punch } */
const _on = new Map();
const _sent = new Map();
const _kinds = new Map();
const _owed = new Map();
let _deps = null;
let _reader = null;
let _timer = null;

function deps() {
  if (!_deps) {
    _deps = {
      mp: () => (typeof mp === 'undefined' ? null : mp),
      now: () => Date.now(),
      random: Math.random,
      logger: console,
      isSummon: (id) => require('./summon-service').isSummon(id),
      stagger: (id, by) => require('./magic-effects-service').stagger(id, by),
      wounds: () => require('./first-aid-service'),
      sameStone: (a, b) => {
        const { membershipsOf } = require('./core/parcel-locks');
        const index = require('./holdstone-service').getIndex();
        if (!index) return false;
        const of = new Set(membershipsOf(index, a).map((m) => m.org.id));
        return membershipsOf(index, b).some((m) => of.has(m.org.id));
      }
    };
  }
  return _deps;
}
function configure(overrides) { _deps = { ...deps(), ...(overrides || {}) }; }
function api() { return deps().mp(); }
function get(id, prop) { try { return api().get(id, prop); } catch { return undefined; } }
function reader() { if (!_reader) _reader = createReader(api); return _reader; }

// ── Gear ────────────────────────────────────────────────────────────────────

/** { armor, body, weapon } of an item: the skills it belongs to. */
function kindOf(baseId) {
  const id = baseId >>> 0;
  if (id === FISTS) return { armor: null, body: false, weapon: 'unarmed' };
  if (_kinds.has(id)) return _kinds.get(id);
  const kind = { armor: null, body: false, weapon: null };
  let res = null;
  try { res = api().lookupEspmRecordById(id); } catch { return kind; }
  const rec = res && res.record;
  const field = (type) => { const f = rec.fields.find((x) => x && x.type === type); return f ? Buffer.from(f.data) : null; };
  if (rec && rec.type === 'WEAP') {
    const dnam = field('DNAM');
    kind.weapon = (dnam && gearTiers.WEAPON_SKILL_BY_ANIM[dnam[0]]) || null;
  } else if (rec && rec.type === 'ARMO') {
    const slots = field('BOD2') || field('BODT');
    if (slots && slots.length >= 8) {
      kind.armor = gearTiers.armorSkill(slots.readUInt32LE(slots.length >= 12 ? 8 : 4));
      kind.body = Boolean(slots.readUInt32LE(0) & BODY_SLOT);
    }
  }
  _kinds.set(id, kind);
  return kind;
}

function wornKinds(actorId) {
  const eq = get(actorId, 'equipment');
  return ((eq && eq.inv && eq.inv.entries) || []).filter((e) => e && (e.worn || e.wornLeft)).map((e) => kindOf(e.baseId));
}

/** The armor the class is built on is worn. */
function armorOk(actorId, klass, worn = wornKinds(actorId)) {
  if (!klass.armor) return true;
  if (klass.armor === 'none') return !worn.some((k) => k.armor === 'heavy_armor' || k.armor === 'light_armor');
  return worn.some((k) => k.body && k.armor === klass.armor);
}

/** The actor's class if it is one of these and its gear is on, or null. */
function active(actorId, codes, { inHand = false } = {}) {
  const s = _on.get(actorId);
  if (!s || !s.klass || !codes.includes(s.klass.code)) return null;
  const worn = wornKinds(actorId);
  if (!armorOk(actorId, s.klass, worn)) return null;
  if (inHand && !worn.some((k) => k.weapon === s.klass.weapon)) return null;
  return s;
}

// ── Fights ──────────────────────────────────────────────────────────────────

function meet(actorId, otherId) {
  const s = _on.get(actorId);
  if (s && s.klass) s.foes.set(otherId, deps().now());
}

function foesOf(s) {
  const now = deps().now();
  for (const [id, at] of s.foes) if (now - at > FIGHT_MS || get(id, 'isDead') !== false) s.foes.delete(id);
  return s.foes.size;
}

function place(actorId) {
  const l = get(actorId, 'locationalData');
  return l && Array.isArray(l.pos) ? l : null;
}
function distance(a, b) {
  const p = place(a);
  const q = place(b);
  if (!p || !q || p.cellOrWorldDesc !== q.cellOrWorldDesc) return Infinity;
  return Math.hypot(p.pos[0] - q.pos[0], p.pos[1] - q.pos[1], p.pos[2] - q.pos[2]);
}
function isBehind(aggressorId, targetId) {
  const a = place(aggressorId);
  const t = place(targetId);
  if (!a || !t || !Array.isArray(t.rot)) return false;
  const dx = a.pos[0] - t.pos[0];
  const dy = a.pos[1] - t.pos[1];
  const len = Math.hypot(dx, dy);
  const z = t.rot[2] * Math.PI / 180;
  return len > 1 && (Math.sin(z) * dx + Math.cos(z) * dy) / len < BEHIND;
}

function hasKeyword(actorId, ...keys) {
  const npc = reader().npc(actorId);
  return Boolean(npc && npc.keywords && keys.some((k) => npc.keywords.has(k)));
}
function isUnholy(id) { return hasKeyword(id, KEYWORDS.UNDEAD, KEYWORDS.GHOST, KEYWORDS.DAEDRA); }
/** The game calls draugr and Dwarven machines creatures too. */
function isBeast(id) {
  return hasKeyword(id, KEYWORDS.ANIMAL, KEYWORDS.CREATURE) && !isUnholy(id) && !hasKeyword(id, KEYWORDS.DWARVEN, KEYWORDS.DRAGON);
}
function healthOf(id) { const p = get(id, 'percentages'); return p ? Number(p.health) : 1; }

// ── Hits ────────────────────────────────────────────────────────────────────

/** What a weapon hit gains from the class of whoever gives it. */
const WEAPON_PERKS = Object.freeze({
  paladin: (s, a, t) => (isUnholy(t) ? 0.2 : 0),
  warrior: (s, a) => (healthOf(a) < 1 / 3 ? 0.1 : 0),
  champion: (s) => (foesOf(s) >= 2 ? 0.1 : 0),
  barbarian: (s) => (deps().now() - s.rageAt <= RAGE_MS ? 0.03 * s.rage : 0),
  rogue: (s, a, t) => (isBehind(a, t) ? 0.15 : 0),
  agent: (s, a, t) => (healthOf(t) >= 0.995 ? 0.1 : 0),
  blademaster: (s) => (foesOf(s) <= 1 ? 0.1 : 0),
  archer: (s, a, t) => { const d = distance(a, t); return Number.isFinite(d) && d > FAR ? 0.1 : 0; },
  ranger: (s, a, t) => (isBeast(t) ? 0.2 : 0),
  assassin: (s, a, t, sneak) => (sneak ? 0.15 : 0),
  spellsword: (s) => {
    if (deps().now() - s.castAt > CAST_MS) return 0;
    s.castAt = -Infinity;
    return 0.15;
  }
});

/** A member of the target's holdstone holds the line beside them. */
function isGuarded(targetId, aggressorId) {
  const target = _on.get(targetId);
  if (!target) return false;
  for (const [id, s] of _on) {
    if (!s.klass || s.klass.code !== 'knight' || id === targetId || id === aggressorId) continue;
    if (distance(id, targetId) > NEAR || !isBlocking(id) || get(id, 'isDead')) continue;
    if (active(id, ['knight']) && deps().sameStone(s.characterId, target.characterId)) return true;
  }
  return false;
}
function isBlocking(id) { try { return Boolean(api().isBlocking(id)); } catch { return false; } }

/** How much of a hit counts. kind: 'weapon', 'spell' or 'heal' (someone else). */
function shareOf(targetId, aggressorId, source, kind, blocked, sneak, damage) {
  if (kind === 'heal') return active(aggressorId, ['healer']) ? 1.2 : 1;
  if (targetId === aggressorId) return 1;
  meet(aggressorId, targetId);
  meet(targetId, aggressorId);

  let share = 1;
  const a = _on.get(aggressorId);
  if (a && a.klass) {
    const perk = kind === 'weapon' && WEAPON_PERKS[a.klass.code];
    if (perk && (!a.klass.weapon || kindOf(source).weapon === a.klass.weapon) && armorOk(aggressorId, a.klass)) {
      share += perk(a, aggressorId, targetId, sneak);
    }
    if (active(aggressorId, ['witchhunter'], { inHand: true }) && deps().isSummon(targetId)) share += 0.15;
  }

  if (active(targetId, ['monk'])) share *= 0.9;
  if (kind === 'spell' && active(targetId, ['witchhunter'], { inHand: true })) share *= 0.9;
  if (isGuarded(targetId, aggressorId)) share *= 0.9;

  if (kind === 'spell' && active(targetId, ['sorcerer'])) giveMagicka(targetId, damage * share * 0.1);
  const t = _on.get(targetId);
  if (kind === 'weapon' && !blocked && t && t.klass && t.klass.code === 'barbarian') {
    const now = deps().now();
    t.rage = now - t.rageAt <= RAGE_MS ? Math.min(RAGE_MAX, t.rage + 1) : 1;
    t.rageAt = now;
  }
  return share;
}

function onHitPower(targetId, aggressorId, source, kind, blocked, sneak, damage) {
  const [target, aggressor, dealt] = [targetId >>> 0, aggressorId >>> 0, Number(damage) || 0];
  let share = shareOf(target, aggressor, source >>> 0, kind, Boolean(blocked), Boolean(sneak), dealt);
  if (kind === 'weapon') share *= deps().wounds().strengthOf(aggressor);
  if (share !== 1) api().setHitShare(share);
  if (kind === 'weapon') deps().wounds().onHit(target, aggressor, source >>> 0, Boolean(blocked), dealt * share);
}

/** After the hit: a battlemage's magicka and a brawler's fifth punch. */
function onWeaponHit(targetId, aggressorId, source) {
  const weapon = kindOf(source).weapon;
  if (weapon === 'one_handed' && active(aggressorId, ['battlemage'])) giveMagicka(aggressorId, 5);
  if (weapon !== 'unarmed') return;
  const s = active(aggressorId, ['brawler']);
  if (!s) return;
  const now = deps().now();
  const same = s.punch && s.punch.target === targetId && now - s.punch.at <= PUNCH_MS;
  s.punch = { target: targetId, at: now, n: same ? s.punch.n + 1 : 1 };
  if (s.punch.n < 5) return;
  s.punch = null;
  if (!get(targetId, 'isDead')) deps().stagger(targetId, aggressorId);
}

function onDeath(victimId, killerId) {
  const id = killerId >>> 0;
  if (!id || id === victimId || !active(id, ['crusader'], { inHand: true }) || !isUnholy(victimId)) return;
  const p = get(id, 'percentages');
  if (p && !get(id, 'isDead')) api().set(id, 'percentages', { ...p, health: Math.min(1, p.health + 0.2) });
}

function onCast(casterId) {
  const s = _on.get(casterId);
  if (s && s.klass && s.klass.code === 'spellsword') s.castAt = deps().now();
}

/** A stream of fire hits many times a second: what it gives is paid out twice a second. */
function giveMagicka(actorId, points) {
  if (!(points > 0)) return;
  const waiting = _owed.has(actorId);
  _owed.set(actorId, (_owed.get(actorId) || 0) + points);
  if (waiting) return;
  const t = setTimeout(() => payMagicka(actorId), 500);
  if (typeof t.unref === 'function') t.unref();
}
function payMagicka(actorId) {
  const points = _owed.get(actorId) || 0;
  _owed.delete(actorId);
  const s = _on.get(actorId);
  const p = get(actorId, 'percentages');
  if (!s || !p || !s.maxMagicka || p.magicka >= 1 || get(actorId, 'isDead')) return;
  try { api().set(actorId, 'percentages', { ...p, magicka: Math.min(1, p.magicka + points / s.maxMagicka) }); } catch { /* left */ }
}

/** A thief's pick holds when it would break. */
function sparesPick(actorId) { return Boolean(active(actorId, ['thief'])) && deps().random() < 0.25; }

// ── The player's own game ───────────────────────────────────────────────────

/**
 * Speed goes on top of the base the skills set. When somebody else sets the
 * base (the skills, a game load, a cage), it starts over from theirs.
 * A fall's damage grows with its height to the power 1.45: 0.62 is half.
 */
const UPDATE_OWNER = `
  if (ctx.value && ctx.sp && ctx.sp.Game) {
    var obC = ctx.state.obClass = ctx.state.obClass || { at: 0, fall: 0, base: -1, extra: 0, mage: false };
    var obCNow = Date.now();
    var obCP = obCNow - obC.at > 200 ? ctx.sp.Game.getPlayer() : null;
    if (obCP) {
      obC.at = obCNow;
      try {
        var obCBase = obCP.getBaseActorValue('SpeedMult');
        if (obCBase > 0) {
          if (Math.abs(obCBase - obC.base) > 0.5) obC.extra = 0;
          var obCWant = (ctx.value.speed || 0) + (ctx.value.sneak && obCP.isSneaking() ? ctx.value.sneak : 0);
          if (obCWant !== obC.extra) {
            obCBase += obCWant - obC.extra;
            obCP.setActorValue('SpeedMult', obCBase);
            obCP.modActorValue('CarryWeight', 0.1);
            obCP.modActorValue('CarryWeight', -0.1);
            obC.extra = obCWant;
          }
          obC.base = obCBase;
        }
        if (ctx.value.magicka || obC.mage) {
          var obCRate = 100 + (ctx.value.magicka || 0);
          if (Math.abs(obCP.getBaseActorValue('MagickaRateMult') - obCRate) > 0.5) obCP.setActorValue('MagickaRateMult', obCRate);
          obC.mage = Boolean(ctx.value.magicka);
        }
        var obCFall = ctx.value.fall ? 0.062 : 0.1;
        if (obC.fall !== obCFall) {
          ctx.sp.Game.setGameSettingFloat('fJumpFallHeightMult', obCFall);
          obC.fall = obCFall;
        }
      } catch (e) {}
    }
  }
`;

function valueOf(actorId) {
  const value = perkOf(actorId);
  const slower = deps().wounds().speedOf(actorId);
  return slower ? { ...value, speed: (value.speed || 0) + slower } : value;
}

function perkOf(actorId) {
  const s = _on.get(actorId);
  if (!s || !s.klass || !armorOk(actorId, s.klass)) return {};
  switch (s.klass.code) {
    case 'scout': return { speed: foesOf(s) ? 5 : 10 };
    case 'infiltrator': return { sneak: 15 };
    case 'mage': return { magicka: 20 };
    case 'acrobat': return { fall: 1 };
    default: return {};
  }
}

function publish(actorId) {
  const m = api();
  if (!m || typeof m.set !== 'function') return;
  const value = valueOf(actorId);
  const text = JSON.stringify(value);
  if (_sent.get(actorId) === text) return;
  try { m.set(actorId, PROPERTY, value); _sent.set(actorId, text); } catch { /* left */ }
}

/** Called for every player on every change of their skills. */
function sync(actorId, { characterId, code = null, maxMagicka = 0 }) {
  const klass = code ? classes.getClass(code) : null;
  const had = _on.get(actorId);
  if (had && had.characterId === characterId && had.klass === klass) had.maxMagicka = maxMagicka;
  else {
    if (!had || had.characterId !== characterId) _sent.delete(actorId);
    _on.set(actorId, { characterId, klass, maxMagicka, foes: new Map(), rage: 0, rageAt: -Infinity, castAt: -Infinity, punch: null });
  }
  publish(actorId);
}

function forget(actorId) { _on.delete(actorId); _sent.delete(actorId); _owed.delete(actorId); }

/** Gear and fights change without a word from the skills. */
function tick() {
  for (const actorId of _on.keys()) publish(actorId);
}

function initialize(overrides) {
  configure(overrides);
  _reader = null;
  const m = api();
  if (!m) return;
  if (typeof m.makeProperty === 'function') m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER, updateNeighbor: '' });
  if (typeof m.setHitShare !== 'function') deps().logger.error('[classes] This server build is too old: class perks do not change hits. Upload the new scam_native.node.');
  m.onHitPower = (...hit) => {
    try { onHitPower(...hit); } catch (err) { deps().logger.error('[classes] hit:', err.message); }
  };
  try { deathEvents.subscribe(NAME, onDeath); } catch { /* already */ }
  weaponHits.subscribe(NAME, onWeaponHit);
  if (!_timer) {
    _timer = setInterval(tick, TICK_MS);
    if (typeof _timer.unref === 'function') _timer.unref();
  }
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  const m = api();
  if (m && m.onHitPower) m.onHitPower = undefined;
  try { deathEvents.unsubscribe(NAME); } catch { /* never subscribed */ }
  weaponHits.unsubscribe(NAME);
  for (const map of [_on, _sent, _kinds, _owed]) map.clear();
  _deps = null;
}

module.exports = { PROPERTY, UPDATE_OWNER, configure, sync, forget, shareOf, onWeaponHit, onDeath, onCast, sparesPick, payMagicka, valueOf, tick, initialize, shutdown };
