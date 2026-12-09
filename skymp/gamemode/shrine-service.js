'use strict';

/**
 * Shrines: praying gives the shrine's blessing.
 *
 * The shrine scripts (vanilla, Dragonborn and Pilgrim's) run on the server in
 * SkyMP, where they cannot cast a spell or recognise the player, so nothing
 * happened. The shrine activators are read from the plugins at boot
 * (core/shrine-records.js); praying blocks the server script and sends the
 * blessing to the player's own game, which casts it and shows the shrine's
 * messages, as the script would have.
 */

const shrineRecords = require('./core/shrine-records');

const MODULE_ID = 'shrines';
const PROPERTY = 'shrineBlessing';
const COOLDOWN_MS = 3000;
const CLEAR_MS = 5000;

const UPDATE_OWNER_SNIPPET = `
  var obV = ctx.value;
  if (!obV || !obV.seq || !ctx.sp || !ctx.sp.Game) return;
  ctx.state.obShrine = ctx.state.obShrine || {};
  if (ctx.state.obShrine.seq === obV.seq) return;
  ctx.state.obShrine.seq = obV.seq;
  if (Math.abs(Date.now() - obV.at) > 60000) return;
  var obPlayer = ctx.sp.Game.getPlayer();
  if (!obPlayer) return;
  // doCombatSpellApply puts the effects on at once (Spell.cast is latent and
  // got lost behind the shrine's message box). A second later the player is
  // checked for the spell's effects; without them it is cast the normal way
  // and checked again. Each step goes to the console (~).
  var obLog = function (m) { try { ctx.sp.printConsole('[shrines] ' + m); } catch (e) {} };
  var obSpell = null;
  try { obSpell = ctx.sp.Spell.from(ctx.sp.Game.getFormEx(obV.spell)); } catch (e) {}
  var obId = (obV.spell >>> 0).toString(16);
  var obHas = function () {
    try {
      var obP = ctx.sp.Game.getPlayer();
      for (var obE = 0; obE < obSpell.getNumEffects(); obE++) {
        if (obP.hasMagicEffect(obSpell.getNthEffectMagicEffect(obE))) return true;
      }
    } catch (e) {}
    return false;
  };
  if (!obSpell) {
    obLog('blessing ' + obId + ': spell not found in this game');
  } else {
    try { obPlayer.doCombatSpellApply(obSpell, obPlayer); } catch (e) { obLog('apply failed: ' + e); }
    ctx.sp.Utility.wait(1).then(function () {
      if (obHas()) { obLog('blessing ' + obId + ' (' + obSpell.getName() + '): active'); return; }
      obLog('blessing ' + obId + ' (' + obSpell.getName() + '): not active after apply, casting');
      var obP = ctx.sp.Game.getPlayer();
      return obSpell.cast(obP, obP).then(function () { return ctx.sp.Utility.wait(1); }).then(function () {
        obLog('blessing ' + obId + ': ' + (obHas() ? 'active after cast' : 'STILL NOT ACTIVE'));
      });
    }).catch(function (e) { obLog('blessing ' + obId + ' check failed: ' + e); });
  }
  var obShow = function (id) {
    try {
      var obMsg = id ? ctx.sp.Message.from(ctx.sp.Game.getFormEx(id)) : null;
      if (obMsg) { obMsg.show(0, 0, 0, 0, 0, 0, 0, 0, 0); return true; }
    } catch (e) {}
    return false;
  };
  obShow(obV.altarMessage);
  if (!obShow(obV.message)) ctx.sp.Debug.notification('You pray at the shrine and feel blessed.');
`;

let _deps = null;
/** lower-case base FormDesc -> shrine */
let _shrines = new Map();
let _ready = false;
let _seq = 0;
const _last = new Map();

function _defaultDeps() {
  return {
    commands: require('./commands'),
    activation: require('./core/activation-events'),
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    findShrines: shrineRecords.findShrines,
    logger: console,
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms)
  };
}

function configure(overrides = {}) {
  _deps = { ..._defaultDeps(), ...overrides };
  return _deps;
}

function deps() { return _deps || configure(); }

function _toId(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v >>> 0;
  if (typeof v === 'string' && /^(0x)?[0-9a-f]+$/i.test(v.trim())) return parseInt(v.trim(), 16) >>> 0;
  return null;
}

function shrineOf(targetId) {
  const api = deps().mp();
  if (!api || typeof api.get !== 'function') return null;
  let desc;
  try { desc = api.get(targetId, 'baseDesc'); } catch { return null; }
  if (typeof desc !== 'string') return null;
  const clean = desc.trim().replace(/^0x/i, '').toLowerCase();
  const [hex, plugin] = clean.split(':');
  if (!hex || !plugin) return null;
  return _shrines.get(`${hex.replace(/^0+(?=.)/, '')}:${plugin}`) || null;
}

/** Synchronous; `false` blocks the server's shrine script. */
function handleActivation(targetId, casterId) {
  if (!_ready) return undefined;
  const target = _toId(targetId);
  const caster = _toId(casterId);
  if (target === null || caster === null) return undefined;
  const shrine = shrineOf(target);
  if (!shrine) return undefined;
  const d = deps();
  if (!d.commands.getActiveCharacterData(caster)) return undefined;
  const now = d.now();
  if (_last.has(caster) && now - _last.get(caster) < COOLDOWN_MS) return false;
  _last.set(caster, now);
  bless(caster, shrine);
  return false;
}

function bless(actorId, shrine) {
  const d = deps();
  const api = d.mp();
  if (!api || typeof api.set !== 'function') return false;
  const value = { seq: ++_seq, at: d.now(), spell: shrine.spell };
  if (shrine.message) value.message = shrine.message;
  if (shrine.altarMessage) value.altarMessage = shrine.altarMessage;
  try {
    api.set(actorId, PROPERTY, value);
  } catch (err) {
    d.logger.error('[shrines] could not send the blessing:', err.message);
    return false;
  }
  // Cleared so a later login does not pray again.
  d.setTimeout(() => {
    try { api.set(actorId, PROPERTY, null); } catch { /* player left */ }
  }, CLEAR_MS);
  return true;
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  const api = d.mp();
  if (api && typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
  }
  d.activation.subscribe(MODULE_ID, handleActivation);
  try {
    _shrines = await d.findShrines(api, (m) => d.logger.log(m));
    _ready = true;
    d.logger.log(`[shrines] ${_shrines.size} shrines found in the plugins; praying at one gives its blessing.`);
  } catch (err) {
    d.logger.error('[shrines] could not read the shrines from the plugins:', err.message);
  }
}

function shutdown() {
  try { deps().activation.unsubscribe(MODULE_ID); } catch { /* not subscribed */ }
  _ready = false;
}

function _resetForTest() {
  _deps = null;
  _shrines = new Map();
  _ready = false;
  _seq = 0;
  _last.clear();
}

module.exports = {
  MODULE_ID,
  PROPERTY,
  UPDATE_OWNER_SNIPPET,
  configure,
  initialize,
  shutdown,
  handleActivation,
  shrineOf,
  bless,
  _resetForTest
};
