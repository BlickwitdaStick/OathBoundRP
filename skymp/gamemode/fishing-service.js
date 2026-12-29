/**
 * fishing-service.js — Skyrim's own fishing, run by the server
 *
 * The game's fishing (ccbgssse001-fish.esm) is a quest on one player's machine,
 * so it does nothing here. This service plays the same game with the same
 * records: the fishing supplies placed at the water, the four rods, each fish's
 * own bites, the odds by water, weather, hour and rod (core/fishing-rules.js,
 * core/fishing-data.js).
 *
 * E on the supplies with a fishing rod in hand: the player steps to the marker,
 * the line is cast, and after a while something nibbles, then pulls. E while it
 * pulls brings it in; E before that, or too late, loses it. The better fish need
 * their own rod. A character finds 5 or 6 fish a day at each spot, a few more at
 * dawn or dusk, and nothing but junk once they are gone; new ones come at six in
 * the morning.
 *
 * The server keeps the time and decides everything. The clients near the spot
 * only show it: the game's own rod, line and splashes.
 */
'use strict';

const data = require('./core/fishing-data');
const rules = require('./core/fishing-rules');

const MODULE_ID = 'fishing';
const PROPERTY = 'oathboundFishing';
const EVENT_SOURCE = '_fishingReel';
const SUBSCRIBER = 'fishing';
const SKILL = 'hunter';

/** EXP by rarity: common, uncommon, rare. Junk teaches little. */
const FISH_EXP = Object.freeze([10, 14, 24]);
const JUNK_EXP = 3;

/** Fade, sheathe, step to the marker and pick up the rod. */
const SETUP_MS = 2100;
const CATCH_MS = 1000;
const FAST_EXIT_MS = 500;
/** The catch is held up this long. */
const SHOW_MS = 1800;
/** E casts again for this long after a turn. */
const AGAIN_MS = 15000;
/** How often the offer looks whether the player is still at the water. */
const AGAIN_CHECK_MS = 500;
/** Nobody reaches the supplies from further away. */
const REACH = 600;
/** Further from the marker than this, the turn is over. */
const LEASH = 250;
const SEEN_FROM = 6000;

const TEXT = Object.freeze({
  rod: 'You must have a fishing rod equipped to use this.',
  mounted: 'You cannot fish while mounted.',
  taken: 'Someone is already fishing here.',
  early: 'There was nothing on your line.',
  nibble: 'You reeled in your line too early.',
  lost: 'You lost your catch.',
  rodTooWeak: 'You lost your catch. It takes a better rod to land this one.'
});

/**
 * Shows the rod and what it does, and seats the player who fishes.
 * One entry of `spots` for each spot this client shows.
 */
const UPDATE_OWNER_SNIPPET = `
  var sp = ctx.sp;
  if (!sp || !sp.Game) return;
  var F = ctx.state.obFish;
  if (!F) F = ctx.state.obFish = { at: 0, spots: {}, me: null };
  var items = (ctx.value && ctx.value.items) || [];
  var fresh = [];
  for (var i = 0; i < items.length; i++) if (items[i].n > F.at) fresh.push(items[i]);
  var keys = Object.keys(F.spots);
  if (!fresh.length && !keys.length && !F.me) return;

  var now = Date.now();
  var FISH = '${data.PLUGIN}';
  var form = function (id) { return sp.Game.getFormFromFile(id, FISH); };
  var refOf = function (id) { return id ? sp.ObjectReference.from(sp.Game.getFormEx(id)) : null; };
  var fade = function (id) { return sp.ImageSpaceModifier.from(form(id)); };
  var gone = function (id) {
    try { var r = refOf(id); if (r) { r.disableNoWait(false); r.delete(); } } catch (e) {}
  };
  var sound = function (id) {
    try { sp.Sound.from(form(id)).play(sp.Game.getPlayer()); } catch (e) {}
  };
  var drop = function (key) {
    var s = F.spots[key];
    if (!s) return;
    delete F.spots[key];
    gone(s.rod); gone(s.fish); gone(s.light);
  };
  var free = function (keepHeld) {
    var me = F.me;
    F.me = null;
    if (!me) return;
    try {
      if (me.step === 1) sp.ImageSpaceModifier.removeCrossFade(0.2);
      if (me.step === 2) fade(0x842).popTo(fade(0x840), 1);
    } catch (e) {}
    try { if (me.dof) sp.ImageSpaceModifier.from(form(0xddd)).remove(); } catch (e) {}
    try { if (me.locked && !keepHeld) sp.Game.enablePlayerControls(true, true, true, true, true, true, true, true, 0); } catch (e) {}
    try { if (me.third) sp.Game.forceThirdPerson(); } catch (e) {}
  };

  for (var j = 0; j < fresh.length; j++) {
    var it = fresh[j];
    F.at = it.n;
    if (it.op === 'start') {
      drop(it.spot);
      F.spots[it.spot] = { it: it, q: [], last: now, placeAt: now + (it.me ? 1200 : 1000), placed: 0, rod: 0 };
      if (it.me) {
        free(false);
        F.me = { spot: it.spot, it: it, at: now, step: 0, locked: false, third: sp.Game.getCameraState() !== 0, dof: false };
        sp.storage['obFishing'] = { spot: it.spot, idleUntil: 0 };
      }
      continue;
    }
    if (F.spots[it.spot]) { F.spots[it.spot].last = now; F.spots[it.spot].q.push(it); }
    if (it.op === 'end' && it.me) {
      if (F.me && F.me.spot === it.spot) free(it.held);
      sp.storage['obFishing'] = it.againMs ? { spot: it.spot, idleUntil: now + it.againMs } : null;
    }
  }

  var me = F.me;
  if (me) {
    try {
      var pl = sp.Game.getPlayer();
      var since = now - me.at;
      if (me.step === 0) {
        me.step = 1;
        // Held by something else already: not ours to free.
        if (sp.Game.isMovementControlsEnabled()) {
          me.locked = true;
          sp.Game.disablePlayerControls(true, true, true, true, true, true, false, true, 0);
        }
        if (pl.isWeaponDrawn()) pl.sheatheWeapon();
        fade(0x841).applyCrossFade(0.3);
      } else if (me.step === 1 && since >= 1100) {
        me.step = 2;
        fade(0x841).popTo(fade(0x842), 1);
        sp.Game.forceFirstPerson();
      }
      // Onto the mark first, and only then turned to the water: a turn in the
      // same frame cancels the move, and the player fished from where they
      // stood, with the rod out of sight.
      if (me.step === 2 && !me.seated && now - (me.movedAt || 0) >= 250) {
        var off = Math.hypot(pl.getPositionX() - me.it.pos[0], pl.getPositionY() - me.it.pos[1]);
        var turn = Math.abs(((pl.getAngleZ() - me.it.rot[2]) % 360 + 540) % 360 - 180);
        me.movedAt = now;
        if (off >= 40) pl.setPosition(me.it.pos[0], me.it.pos[1], me.it.pos[2]);
        else if (turn >= 5) pl.setAngle(0, 0, me.it.rot[2]);
        else me.seated = true;
      }
      if (me.step === 2 && since >= 1700 && (me.seated || since >= 3000)) {
        me.step = 3;
        fade(0x842).popTo(fade(0x840), 1);
      }
    } catch (e) { if (me.step < 3 && now - me.at > 3000) me.step = 3; }
    // The server went quiet: never leave a player held.
    if (F.me && (!F.spots[me.spot] || now - F.spots[me.spot].last > 40000)) { free(false); sp.storage['obFishing'] = null; }
  }

  keys = Object.keys(F.spots);
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    var s = F.spots[key];
    try {
      if (now - s.last > 40000) { drop(key); continue; }
      if (!s.placed) {
        if (now < s.placeAt) continue;
        s.placed = now;
        var marker = sp.ObjectReference.from(form(s.it.marker));
        var cell = marker ? marker.getParentCell() : null;
        if (!cell || !cell.isAttached()) { if (!s.it.me) drop(key); continue; }
        var rod = marker.placeAtMe(form(s.it.rod), 1, false, false);
        s.rod = rod.getFormID();
        rod.setAngle(s.it.rot[0], s.it.rot[1], s.it.rot[2]);
        continue;
      }
      var act = refOf(s.rod);
      var ready = act && act.is3DLoaded() && now - s.placed >= 150;
      while (s.q.length) {
        var o = s.q[0];
        if (o.op === 'end') { drop(key); break; }
        if (!ready && now - s.placed < 4000) break;
        if (o.op === 'tug' && o.at === undefined) {
          // The pull starts as a nibble, the way the game does it.
          o.at = now;
          if (act) { act.setAnimationVariableFloat('iFishBite', o.bite); act.playAnimation('Nibble'); }
        }
        if (o.op === 'tug' && now - o.at < ${rules.BITE_MS}) break;
        s.q.shift();
        if (o.op === 'show') {
          sound(0x895);
          if (o.rare) sound(0x899);
          var at = sp.ObjectReference.from(form(s.it.marker));
          var base = sp.Game.getFormFromFile(o.item[0], o.item[1]);
          if (!at || !base) continue;
          var fish = at.placeAtMe(base, 1, false, false);
          fish.blockActivation(true);
          s.fish = fish.getFormID();
          var light = at.placeAtMe(form(0x3dcd9), 1, false, true);
          s.light = light ? light.getFormID() : 0;
          s.show = { node: o.node, step: 0, at: now };
          if (F.me && F.me.spot === s.it.spot) { F.me.dof = true; sp.ImageSpaceModifier.from(form(0xddd)).apply(1); }
          continue;
        }
        if (!act) continue;
        if (o.pop) act.setAnimationVariableFloat('iFishPopulation', o.pop);
        act.playAnimation(o.ev);
        if (F.me && F.me.spot === s.it.spot) {
          if (o.ev === 'CatchSuccess') sound(0x3dcd5);
          if (o.shake) sp.Game.shakeController(o.shake[0], o.shake[1], o.shake[2]);
        }
      }
      if (s.show && s.fish) {
        var f = refOf(s.fish);
        var m = sp.ObjectReference.from(form(s.it.marker));
        var quiet = function (p) { if (p && p.catch) p.catch(function () {}); };
        if (f && s.show.step === 0 && f.is3DLoaded()) {
          s.show.step = 1; s.show.next = now + 60;
          quiet(f.setMotionType(4, true));
          f.disableNoWait(false);
        } else if (f && s.show.step === 1 && now >= s.show.next) {
          s.show.step = 2; s.show.next = now + 60;
          quiet(f.moveToNode(m, s.show.node));
          if (s.light) quiet(refOf(s.light).moveToNode(m, 'LightNode'));
        } else if (f && s.show.step === 2 && now >= s.show.next) {
          s.show.step = 3;
          f.enableNoWait(true);
          if (s.light) refOf(s.light).enableNoWait(false);
        }
      }
    } catch (e) { s.q.shift(); }
  }
`;

/** Tells the server the player pressed the game's Activate key with a line out. */
const SOURCE_SNIPPET = `
  var menus = ['BarterMenu','Book Menu','Console','ContainerMenu','Crafting Menu','Dialogue Menu',
    'FavoritesMenu','GiftMenu','InventoryMenu','Journal Menu','Loading Menu','Lockpicking Menu',
    'MagicMenu','MapMenu','RaceSex Menu','Sleep/Wait Menu','StatsMenu','Training Menu','TweenMenu'];
  ctx.sp.on('buttonEvent', function (e) {
    if (!e || !e.isDown) return;
    var f = ctx.sp.storage['obFishing'];
    if (!f || !f.spot) return;
    if (e.userEventName !== 'Activate' && !(e.device === 0 && e.code === 18)) return;
    try { if (ctx.sp.Ui.isTextInputEnabled()) return; } catch (err) {}
    for (var i = 0; i < menus.length; i++) { try { if (ctx.sp.Ui.isMenuOpen(menus[i])) return; } catch (err) {} }
    try { var br = ctx.sp.browser; if (br && typeof br.isFocused === 'function' && br.isFocused()) return; } catch (err) {}
    if (f.idleUntil) {
      if (Date.now() > f.idleUntil) { ctx.sp.storage['obFishing'] = null; return; }
      // E on something is for that something.
      try { if (ctx.sp.Game.getCurrentCrosshairRef()) return; } catch (err) {}
    }
    ctx.sendEvent({ spot: f.spot });
  });
`;

let _deps = null;
let _world = null;
let _rods = [];
let _next = 0;
let _unsubscribeRemoved = null;
/** actorId -> the line in the water */
const _turns = new Map();
/** spot ref id -> actorId */
const _busy = new Map();
/** actorId -> { spotId, spot, timer }: E casts again */
const _again = new Map();
/** "characterId:spotId" -> { left, bonus, resetAt } */
const _fish = new Map();
/** characterId -> Set of what they ever caught */
const _caught = new Map();
/** actorId -> { items, timer } not yet cleared from PROPERTY */
const _sent = new Map();
const _biomes = new Map();
const _spots = new Map();
const _junk = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    activationEvents: require('./core/activation-events'),
    weaponHits: require('./core/weapon-hit-events'),
    giveItem: (o) => require('./core/transaction-service').giveItem(o),
    skillLevel: (characterId) => require('./skills-service').skillLevel(characterId, SKILL),
    perkBonus: (characterId) => require('./skills-service').perkBonus(characterId, SKILL, 'gather.fish'),
    report: (a) => require('./core/skill-activity').report(a),
    nameOf: (id) => require('./core/form-names').nameOf(id),
    isDowned: (characterId) => require('./death-service').isDowned(characterId),
    isRiding: (actorId) => require('./horse-service').isRiding(actorId),
    isNeverFound: (desc) => { const g = require('./core/gear-tiers'); return Boolean(g.rareOf(desc)) || g.isOut(desc); },
    hour: () => require('./sky-service').gameHourNow(),
    raining: isRaining,
    refreshPrompt: (actorId) => { const keys = require('./look-keys-service'); if (keys.isActive()) keys.refresh(actorId); },
    random: Math.random,
    now: Date.now,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h; },
    clearTimeout: (h) => clearTimeout(h),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

/** Staff weather first, then the server's own. Class 2 is rain. */
function isRaining() {
  const state = require('./weather-service').getInstance().getState();
  if (state && state.mode !== 'auto' && Number.isInteger(state.classification)) return state.classification === 2;
  return require('./sky-service').skyNow().weather === 2;
}

const failed = (err) => deps().logger.error('[fishing] turn failed:', err.message);
const say = (actorId, text) => deps().commands.sendNotification(actorId, text);
const refresh = (actorId) => { try { deps().refreshPrompt(actorId); } catch { /* prompts are off */ } };

// ── World ───────────────────────────────────────────────────────────────────

const lookup = (id) => deps().mp().lookupEspmRecordById(id);

function idOf(desc) {
  try { const id = deps().mp().getIdFromDesc(desc); return id ? id >>> 0 : 0; } catch { return 0; }
}

function descOf(id) {
  try { return String(deps().mp().getDescFromId(id) || ''); } catch { return ''; }
}

/** [local id, plugin], for a client whose load order numbers the plugins its own way. */
function splitDesc(id) {
  const [local, plugin] = descOf(id).split(':');
  return [parseInt(local, 16) || 0, plugin || ''];
}

function locationOf(id) {
  try { const l = deps().mp().get(id, 'locationalData'); return l && Array.isArray(l.pos) ? l : null; } catch { return null; }
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function world() {
  if (!_world) {
    _world = data.readWorld(lookup, idOf);
    _world.fishIds = new Set(Object.values(_world.fish).flatMap((l) => [l.clear, l.rain]).flat(3).map((c) => c.items[0]));
    _rods = data.RODS.map(idOf);
  }
  return _world;
}

/** The water at a fishing supplies activator, or null for anything else. */
function biomeAt(refId) {
  let desc = '';
  try { desc = String(deps().mp().get(refId, 'baseDesc') || '').toLowerCase(); } catch { return null; }
  if (!desc) return null;
  if (!_biomes.has(desc)) {
    let biome = null;
    try { biome = data.biomeOf(idOf(desc), lookup); } catch { biome = null; }
    _biomes.set(desc, biome);
  }
  return _biomes.get(desc);
}

function spotAt(refId, biome) {
  if (!_spots.has(refId)) _spots.set(refId, { ...data.readSpot(refId, lookup), biome });
  return _spots.get(refId);
}

function junkOf(spot) {
  if (!spot.junkList) return world().junk;
  if (!_junk.has(spot.junkList)) _junk.set(spot.junkList, data.readJunk(spot.junkList, lookup));
  return _junk.get(spot.junkList);
}

function wornIds(actorId) {
  let eq = null;
  try { eq = deps().mp().get(actorId, 'equipment'); } catch { eq = null; }
  const entries = (eq && eq.inv && Array.isArray(eq.inv.entries)) ? eq.inv.entries : [];
  return entries.filter((e) => e && (e.worn || e.wornLeft)).map((e) => e.baseId >>> 0);
}

/** Which rod is in hand: its place in the game's list, or -1. */
function rodOf(actorId) {
  world();
  const worn = wornIds(actorId);
  return _rods.findIndex((id) => id && worn.includes(id));
}

const isSame = (actorId, characterId) => {
  const c = deps().commands.getActiveCharacterData(actorId);
  return Boolean(c && c.characterId === characterId);
};

function downed(characterId) {
  try { return Boolean(deps().isDowned(characterId)); } catch { return false; }
}

// ── Fish left at a spot ─────────────────────────────────────────────────────

function fishAt(characterId, spotId) {
  const d = deps();
  const now = d.now();
  const hour = d.hour();
  const key = `${characterId}:${spotId}`;
  let f = _fish.get(key);
  if (!f || now >= f.resetAt) {
    if (_fish.size > 5000) for (const [k, v] of _fish) if (now >= v.resetAt) _fish.delete(k);
    // A game day is 12 real hours.
    f = { left: rules.basePopulation(d.random), bonus: false, resetAt: now + rules.hoursToMorning(hour) * 1800000 };
    _fish.set(key, f);
  }
  if (!f.bonus && rules.isMorningEvening(hour)) {
    f.bonus = true;
    f.left += rules.morningEveningBonus(d.random);
  }
  return f;
}

async function caughtBy(characterId) {
  if (!_caught.has(characterId)) {
    const rows = await deps().db.query('SELECT DISTINCT base_id FROM inventory_transactions WHERE character_id = ? AND module = ?', [characterId, MODULE_ID]);
    _caught.set(characterId, new Set(rows.map((r) => Number(r.base_id) >>> 0)));
  }
  return _caught.get(characterId);
}

// ── What the clients show ───────────────────────────────────────────────────

function show(actorId, action) {
  const d = deps();
  const sent = _sent.get(actorId) || { items: [], timer: null };
  _next = Math.max(_next + 1, d.now());
  sent.items.push({ n: _next, ...action });
  if (sent.timer) d.clearTimeout(sent.timer);
  _sent.set(actorId, sent);
  try { d.mp().set(actorId, PROPERTY, { items: sent.items }); } catch { _sent.delete(actorId); return; }
  // Cleared, so a later login does not play it again.
  sent.timer = d.setTimeout(() => {
    _sent.delete(actorId);
    try { d.mp().set(actorId, PROPERTY, { items: [] }); } catch { /* the player left */ }
  }, 5000);
}

/** To the player and everyone who saw them start. */
function showAll(turn, action) {
  for (const a of turn.watchers) show(a, { spot: turn.spotId, ...action, ...(a === turn.actorId ? { me: 1 } : {}) });
}

function watchersOf(actorId) {
  const at = locationOf(actorId);
  const near = new Set([actorId]);
  if (!at) return near;
  for (const a of deps().commands.listActiveActorIds()) {
    const l = locationOf(a);
    if (l && l.cellOrWorldDesc === at.cellOrWorldDesc && distance(l.pos, at.pos) <= SEEN_FROM) near.add(a);
  }
  return near;
}

// ── A turn ──────────────────────────────────────────────────────────────────

/** Runs `fn` in `ms`, unless the turn is over or the player is not at the water any more. */
function later(turn, ms, fn) {
  const d = deps();
  d.clearTimeout(turn.timer);
  turn.timer = d.setTimeout(() => {
    if (_turns.get(turn.actorId) !== turn) return;
    if (!stillThere(turn)) { finish(turn, {}); return; }
    try { fn(); } catch (err) { failed(err); finish(turn, {}); }
  }, ms);
}

function stillThere(turn) {
  if (!isSame(turn.actorId, turn.characterId) || downed(turn.characterId)) return false;
  if (turn.phase === 'setup') return true;
  const at = locationOf(turn.actorId);
  return Boolean(at && at.cellOrWorldDesc === turn.place && distance(at.pos, turn.spot.marker.pos) <= LEASH);
}

function setPhase(turn, phase) {
  turn.phase = phase;
  refresh(turn.actorId);
}

async function startTurn(actorId, characterId, spotId, spot, rod) {
  const d = deps();
  const at = locationOf(actorId);
  const turn = { actorId, characterId, spotId, spot, rod, phase: 'setup', place: at ? at.cellOrWorldDesc : '', hit: null, timer: null, watchers: new Set() };
  _turns.set(actorId, turn);
  _busy.set(spotId, actorId);
  let caught;
  try { caught = await caughtBy(characterId); } catch (err) {
    drop(turn);
    say(actorId, 'You cannot fish here right now.');
    throw err;
  }
  if (_turns.get(actorId) !== turn) return;
  const fish = fishAt(characterId, spotId);
  const rainy = d.raining() || wornIds(actorId).includes(idOf(data.RING_OF_KYNARETH));
  const lists = world().fish[spot.biome];
  turn.fish = fish;
  turn.hit = rules.nextCatch({
    fish: rainy ? lists.rain : lists.clear, junk: junkOf(spot), rod, left: fish.left, hour: d.hour(),
    firstEver: ![...caught].some((id) => world().fishIds.has(id)), isCaught: (c) => c.items.some((id) => caught.has(id)), random: d.random
  });
  turn.watchers = watchersOf(actorId);
  const look = rules.populationLook(fish.left);
  showAll(turn, { op: 'start', marker: splitDesc(spot.marker.id)[0], pos: spot.marker.pos, rot: spot.marker.rot, rod: data.ROD_EFFECTS[rod] });
  refresh(actorId);
  later(turn, SETUP_MS, () => {
    setPhase(turn, 'waiting');
    showAll(turn, { op: 'anim', ev: 'Cast', pop: look, shake: [0.09, 0, 0.6] });
    later(turn, rules.CAST_MS, () => {
      showAll(turn, { op: 'anim', ev: ['', 'IdleEmpty', 'IdleSparse', 'IdleFull'][look] });
      later(turn, rules.firstWaitMs(d.random), () => wait(turn));
    });
  });
}

/** Nibble by nibble, then the pull. */
function wait(turn) {
  if (!turn.hit) { say(turn.actorId, TEXT.early); fail(turn, { fast: true }); return; }
  const times = rules.biteTimes(turn.hit);
  const step = (i) => {
    if (i >= times.nibbles.length) { later(turn, times.hookMs, () => hook(turn)); return; }
    later(turn, times.nibbles[i], () => {
      if (turn.phase !== 'nibble') setPhase(turn, 'nibble');
      showAll(turn, { op: 'anim', ev: 'Nibble', shake: turn.hit.small ? [0.5, 0, 0.45] : [0, 0.6, 0.45] });
      step(i + 1);
    });
  };
  step(0);
}

function hook(turn) {
  setPhase(turn, 'hooked');
  const { fish, small } = turn.hit;
  showAll(turn, { op: 'tug', ev: fish ? 'BiteFish' : 'BiteObject', bite: fish ? 3 : 4, shake: fish ? (small ? [1, 0.05, 0.45] : [0.2, 0.65, 0.45]) : [0.5, 0, 0.45] });
  later(turn, rules.HOOKED_MS + rules.BITE_MS, () => {
    say(turn.actorId, TEXT.lost);
    fail(turn, { scared: fish });
  });
}

/** E with the line out. */
function reel(actorId) {
  const turn = _turns.get(actorId);
  if (!turn) return;
  if (turn.phase === 'waiting') {
    say(actorId, TEXT.early);
    fail(turn, { fast: true });
  } else if (turn.phase === 'nibble') {
    say(actorId, TEXT.nibble);
    fail(turn, { fast: true, scared: true });
  } else if (turn.phase === 'hooked') {
    const { hit } = turn;
    if (hit.rod && hit.rod !== _rods[turn.rod]) {
      say(actorId, TEXT.rodTooWeak);
      fail(turn, { scared: hit.fish });
    } else {
      land(turn);
    }
  }
}

function fail(turn, { fast = false, scared = false }) {
  if (scared) turn.fish.left = Math.max(0, turn.fish.left - 1);
  turn.phase = 'over';
  refresh(turn.actorId);
  showAll(turn, { op: 'anim', ev: fast ? 'FastExit' : 'CatchFail', shake: [1, 0, 0.4] });
  later(turn, fast ? FAST_EXIT_MS : CATCH_MS, () => finish(turn, { again: true }));
}

function land(turn) {
  const { hit } = turn;
  turn.phase = 'over';
  refresh(turn.actorId);
  if (hit.fish) turn.fish.left = Math.max(0, turn.fish.left - 1);
  showAll(turn, { op: 'anim', ev: 'CatchSuccess', shake: hit.small ? [1, 0.08, 0.4] : [0.1, 1, 0.4] });
  later(turn, CATCH_MS, () => { give(turn).catch((err) => { failed(err); finish(turn, {}); }); });
}

async function itemOf(turn) {
  const d = deps();
  if (turn.hit.fish) return turn.hit.items[0];
  let skill = 0;
  try { skill = Number(await d.skillLevel(turn.characterId)) || 0; } catch { skill = 0; }
  // Skyrim goes by the player's level, up to about 50.
  const level = Math.max(1, Math.round(skill / 2));
  const allowed = (id) => !d.isNeverFound(descOf(id));
  const roll = (list) => data.rollItem(list, { lookup, level, allowed, random: d.random });
  return roll(turn.hit.list) || (junkOf(turn.spot)[0] || []).reduce((id, c) => id || roll(c.list), 0);
}

async function give(turn) {
  const d = deps();
  const { actorId, characterId, hit } = turn;
  // Nothing may end the turn between the item and the show.
  const itemId = await itemOf(turn);
  let count = 1;
  if (hit.fish) {
    try { if (d.random() * 100 < await d.perkBonus(characterId)) count = 2; } catch { count = 1; }
  }
  if (_turns.get(actorId) !== turn) return;
  const ok = itemId && await d.giveItem({
    actorId, characterId, baseId: itemId, count, reason: 'fishing', module: MODULE_ID,
    idempotencyKey: `${MODULE_ID}_${characterId}_${turn.spotId.toString(16)}_${d.now()}`
  });
  if (!ok) {
    say(actorId, 'Your catch could not be added to your inventory.');
    if (_turns.get(actorId) === turn) finish(turn, {});
    return;
  }
  const caught = _caught.get(characterId);
  if (caught) caught.add(itemId);
  const name = d.nameOf(itemId) || (hit.fish ? 'a fish' : 'something');
  d.report({ characterId, skill: SKILL, amount: hit.fish ? FISH_EXP[hit.rarity] * count : JUNK_EXP, source: 'fishing', what: `Caught ${count > 1 ? `${count} ` : ''}${name}` });
  if (_turns.get(actorId) !== turn) return;
  showAll(turn, { op: 'show', item: splitDesc(itemId), node: hit.node, rare: hit.rarity === rules.RARITY.rare ? 1 : 0 });
  later(turn, SHOW_MS, () => finish(turn, { again: true }));
}

function drop(turn) {
  deps().clearTimeout(turn.timer);
  if (_turns.get(turn.actorId) === turn) _turns.delete(turn.actorId);
  if (_busy.get(turn.spotId) === turn.actorId) _busy.delete(turn.spotId);
}

function finish(turn, { again = false }) {
  if (_turns.get(turn.actorId) !== turn) return;
  drop(turn);
  const { actorId } = turn;
  // Someone down stays held: death-service frees them.
  showAll(turn, { op: 'end', againMs: again ? AGAIN_MS : 0, held: downed(turn.characterId) ? 1 : 0 });
  if (again) {
    const d = deps();
    const mine = { spotId: turn.spotId, spot: turn.spot, place: turn.place };
    _again.set(actorId, mine);
    const until = d.now() + AGAIN_MS;
    const check = () => {
      if (_again.get(actorId) !== mine) return;
      if (d.now() < until && atWater(actorId, mine)) { d.setTimeout(check, AGAIN_CHECK_MS); return; }
      _again.delete(actorId);
      refresh(actorId);
    };
    check();
  }
  refresh(actorId);
}

const atWater = (actorId, last) => {
  const at = locationOf(actorId);
  return Boolean(at && at.cellOrWorldDesc === last.place && distance(at.pos, last.spot.marker.pos) <= LEASH);
};

/** Hit, or gone: the line comes in at once. */
function stop(actorId) {
  const turn = _turns.get(actorId);
  if (turn) finish(turn, {});
  _again.delete(actorId);
}

function useSpot(actorId, characterId, spotId, biome) {
  const d = deps();
  const by = _busy.get(spotId);
  if (by !== undefined && _turns.has(by)) return say(actorId, TEXT.taken);
  const rod = rodOf(actorId);
  if (rod < 0) return say(actorId, TEXT.rod);
  let riding = false;
  try { riding = d.isRiding(actorId); } catch { riding = false; }
  if (riding) return say(actorId, TEXT.mounted);
  const spot = spotAt(spotId, biome);
  if (!spot.marker) {
    d.logger.error(`[fishing] ${descOf(spotId)} is not linked to a fishing marker, nobody can fish there.`);
    return say(actorId, 'You cannot fish here.');
  }
  const at = locationOf(actorId);
  if (!at || distance(at.pos, spot.marker.pos) > REACH) return say(actorId, 'You are too far from the water.');
  _again.delete(actorId);
  startTurn(actorId, characterId, spotId, spot, rod).catch(failed);
  return undefined;
}

// ── Hooks ───────────────────────────────────────────────────────────────────

/** Synchronous activation hook. False: the game does nothing by itself. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || target === caster) return undefined;
  // E is for the line while it is out.
  if (_turns.has(caster)) return false;
  const biome = biomeAt(target);
  if (!biome) return undefined;
  const c = deps().commands.getActiveCharacterData(caster);
  if (!c || !c.characterId || downed(c.characterId)) return false;
  useSpot(caster, c.characterId, target, biome);
  return false;
}

function onReel(actorId, payload) {
  const spotId = Number(payload && payload.spot) >>> 0;
  const turn = _turns.get(actorId);
  if (turn) { if (turn.spotId === spotId) reel(actorId); return; }
  const last = _again.get(actorId);
  if (!last || last.spotId !== spotId) return;
  const c = deps().commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId || downed(c.characterId) || !atWater(actorId, last)) return;
  useSpot(actorId, c.characterId, spotId, last.spot.biome);
}

/** The keys shown while fishing (look-keys-service.js), or null. */
function promptFor(actorId, targetId) {
  const turn = _turns.get(actorId);
  if (turn) {
    if (!['waiting', 'nibble', 'hooked'].includes(turn.phase)) return { kind: null, keys: [] };
    return { kind: 'use', targetId: 0, name: 'Fishing', keys: [{ key: 'E', label: 'Reel in' }] };
  }
  if (_again.has(actorId) && !targetId) return { kind: 'use', targetId: 0, name: 'Fishing', keys: [{ key: 'E', label: 'Cast again' }] };
  return null;
}

/** True when a key press belongs to the line and to nothing else. */
const takesKey = (actorId, key, targetId) => _turns.has(actorId) || (key === 'E' && !targetId && _again.has(actorId));

function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  if (api && typeof api.makeEventSource === 'function') {
    api.makeEventSource(EVENT_SOURCE, SOURCE_SNIPPET);
    api[EVENT_SOURCE] = (actorId, payload) => { try { onReel(Number(actorId) >>> 0, payload); } catch (err) { failed(err); } };
  }
  d.activationEvents.subscribe(SUBSCRIBER, handleActivation);
  d.weaponHits.subscribe(SUBSCRIBER, (targetId) => { if (_turns.has(targetId)) stop(targetId); });
  if (typeof d.commands.onCharacterRemoved === 'function') {
    _unsubscribeRemoved = d.commands.onCharacterRemoved((actorId, character) => {
      stop(actorId >>> 0);
      if (character) _caught.delete(character.characterId);
    });
  }
  if (!api) return;
  try {
    const w = world();
    if (!w.fishIds.size || !w.junk.length || _rods.some((id) => !id)) throw new Error(`${data.PLUGIN} is not in the load order`);
    d.logger.log(`[fishing] ${w.fishIds.size} kinds of fish bite at the fishing supplies.`);
  } catch (err) {
    _world = null;
    d.logger.error(`[fishing] nobody can fish: ${err.message}`);
  }
}

function shutdown() {
  const d = deps();
  for (const turn of [..._turns.values()]) finish(turn, {});
  _again.clear();
  try { d.activationEvents.unsubscribe(SUBSCRIBER); } catch { /* never subscribed */ }
  d.weaponHits.unsubscribe(SUBSCRIBER);
  if (_unsubscribeRemoved) _unsubscribeRemoved();
  _unsubscribeRemoved = null;
  const api = d.mp();
  if (api && api[EVENT_SOURCE]) api[EVENT_SOURCE] = () => {};
}

function _resetForTest() {
  for (const m of [_turns, _busy, _again, _fish, _caught, _sent, _biomes, _spots, _junk]) m.clear();
  _world = null; _rods = []; _next = 0; _deps = null; _unsubscribeRemoved = null;
}

module.exports = {
  MODULE_ID, PROPERTY, EVENT_SOURCE, UPDATE_OWNER_SNIPPET, SOURCE_SNIPPET, TEXT, FISH_EXP, JUNK_EXP, SETUP_MS, SHOW_MS, AGAIN_MS,
  configure, initialize, shutdown, handleActivation, onReel, promptFor, takesKey, stop, fishAt, biomeAt, spotAt, world,
  _turns, _again, _resetForTest
};
