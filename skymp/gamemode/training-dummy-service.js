/**
 * training-dummy-service.js — damage numbers on training dummies
 *
 * A dummy is not an actor, so the server never works out what a hit on one
 * does. The player's game reports the hit, the server answers with what the
 * same hit takes from someone without armor (mp.getHitDamage: weapon, skill,
 * perks, condition and enchantment, or the spell), and the number floats up
 * from the dummy for the player who hit it.
 */

'use strict';

const { DUMMY_CHECK } = require('./core/training-dummies');

const MODULE_ID = 'training-dummies';
const PROPERTY = 'obDummyHits';
const EVENT_SOURCE = '_onDummyHit';
const FISTS = 0x1f4;
/** The same weapon or spell twice within this is one hit. */
const REPEAT_MS = 100;
/** A held stream (Flames) shows what it did about twice a second. */
const STREAM_MS = 500;
const KEEP = 6;
const CLEAR_MS = 3000;
const SHOWN_MS = 1300;

const SOURCE_SNIPPET = `${DUMMY_CHECK}
  ctx.sp.on('hit', function (e) {
    try {
      var player = ctx.sp.Game.getPlayer();
      var attacker = e.aggressor || e.agressor;
      if (!player || !attacker || !e.target || attacker.getFormID() !== player.getFormID()) return;
      if (!isDummy(e.target)) return;
      ctx.sendEvent({
        ref: e.target.getFormID(),
        source: e.source ? e.source.getFormID() : ${FISTS},
        power: !!e.isPowerAttack,
        sneak: !!player.isSneaking()
      });
    } catch (err) {}
  });
`;

/** Runs every frame: each hit is a text that rises over the dummy and goes. */
const UPDATE_OWNER_SNIPPET = `
  var sp = ctx.sp;
  var st = ctx.state.obDummy = ctx.state.obDummy || { seen: 0, texts: [], res: null };
  var hits = (ctx.value && ctx.value.hits) || [];
  if (!hits.length && !st.texts.length) return;
  if (!st.res) {
    try { st.res = { w: sp.Utility.getINIInt('iSize W:Display') || 1920, h: sp.Utility.getINIInt('iSize H:Display') || 1080 }; } catch (e) { st.res = { w: 1920, h: 1080 }; }
  }
  var now = Date.now();
  for (var i = 0; i < hits.length; i++) {
    var h = hits[i];
    if (h.n <= st.seen) continue;
    st.seen = h.n;
    try {
      var ref = sp.ObjectReference.from(sp.Game.getFormEx(h.ref));
      if (!ref) continue;
      st.texts.push({ x: ref.getPositionX(), y: ref.getPositionY(), z: ref.getPositionZ() + 135,
        side: (h.n % 3 - 1) * 30, at: now, label: String(h.damage),
        color: h.power ? [1, 0.55, 0.2, 1] : [1, 0.93, 0.75, 1], size: h.power ? 0.85 : 0.65, id: null });
    } catch (e) {}
  }
  st.texts = st.texts.filter(function (t) {
    var age = (now - t.at) / ${SHOWN_MS};
    var p = null;
    if (age < 1) { try { p = sp.worldPointToScreenPoint([t.x, t.y, t.z + age * 45])[0]; } catch (e) {} }
    var shown = p && p[2] > 0 && p[2] < 1 && p[0] > 0 && p[0] < 1 && p[1] > 0 && p[1] < 1;
    try {
      if (!shown) {
        if (t.id !== null) sp.destroyText(t.id);
        t.id = null;
      } else {
        var x = Math.round(p[0] * st.res.w) + t.side, y = Math.round((1 - p[1]) * st.res.h);
        if (t.id === null) { t.id = sp.createText(x, y, t.label, t.color); sp.setTextSize(t.id, t.size); }
        else sp.setTextPos(t.id, x, y);
        sp.setTextColor(t.id, [t.color[0], t.color[1], t.color[2], age < 0.6 ? 1 : (1 - age) / 0.4]);
      }
    } catch (e) {}
    return age < 1;
  });
`;

let _deps = null;
/** Counts on over a restart: a game shows a number once. */
let _n = 0;
/** actorId -> { hits, last: Map(source -> time), stream, timer } */
const _players = new Map();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    commands: require('./commands'),
    now: () => Date.now(),
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; },
    clearTimeout: (t) => clearTimeout(t),
    logger: console,
    ...overrides
  };
  _n = _deps.now();
  return _deps;
}
const deps = () => _deps || configure();

function send(actorId, hits) {
  try { deps().mp().set(actorId, PROPERTY, { hits }); return true; } catch { return false; }
}

function show(actorId, player, hit) {
  const d = deps();
  player.hits = [...player.hits, { n: ++_n, ...hit }].slice(-KEEP);
  if (player.timer) d.clearTimeout(player.timer);
  // Cleared, or it would be saved with the character.
  player.timer = d.setTimeout(() => { _players.delete(actorId); send(actorId, []); }, CLEAR_MS);
  send(actorId, player.hits);
}

function onHit(actorId, report) {
  const d = deps();
  const source = Number(report && report.source) >>> 0;
  const ref = Number(report && report.ref) >>> 0;
  if (!source || !ref) return;
  const c = d.commands.getActiveCharacterData(actorId);
  if (!c || !c.characterId) return;

  const now = d.now();
  let player = _players.get(actorId);
  if (!player) _players.set(actorId, player = { hits: [], last: new Map(), stream: null, timer: null });

  const before = player.last.get(source);
  const hit = d.mp().getHitDamage(actorId, source, Boolean(report.power), Boolean(report.sneak));
  if (!hit) return;
  if (player.last.size > 50) player.last.clear();

  if (hit.stream) {
    // Per second, and a hit every few frames: each is worth the time since
    // the last one, as when it burns someone (ActionListener::OnSpellHit).
    player.last.set(source, now);
    if (!player.stream || player.stream.source !== source || now - player.stream.shown > 2000) player.stream = { source, sum: 0, shown: now };
    player.stream.sum += hit.damage * (before === undefined ? 0.25 : Math.min(1, (now - before) / 1000));
    if (now - player.stream.shown < STREAM_MS) return;
    const damage = Math.round(player.stream.sum);
    player.stream = { source, sum: 0, shown: now };
    if (damage > 0) show(actorId, player, { ref, damage });
    return;
  }
  if (before !== undefined && now - before < REPEAT_MS) return;
  player.last.set(source, now);
  const damage = Math.round(hit.damage + hit.magic);
  if (damage > 0) show(actorId, player, { ref, damage, ...(report.power ? { power: true } : {}) });
}

function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (!api) return;
  if (typeof api.getHitDamage !== 'function') {
    d.logger.error('[training-dummies] This server build is too old: dummies show no damage. Upload the new scam_native.node.');
    return;
  }
  api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  api.makeEventSource(EVENT_SOURCE, SOURCE_SNIPPET);
  api[EVENT_SOURCE] = (actorId, report) => {
    try { onHit(Number(actorId) >>> 0, report); } catch (err) { d.logger.error('[training-dummies]', err.message); }
  };
}

function shutdown() {
  const d = deps();
  for (const [actorId, player] of _players) {
    if (player.timer) d.clearTimeout(player.timer);
    send(actorId, []);
  }
  _players.clear();
  const api = d.mp();
  if (api && api[EVENT_SOURCE]) api[EVENT_SOURCE] = () => {};
}

module.exports = { MODULE_ID, PROPERTY, EVENT_SOURCE, SOURCE_SNIPPET, UPDATE_OWNER_SNIPPET, STREAM_MS, CLEAR_MS, SHOWN_MS, configure, initialize, shutdown, onHit, _players };
