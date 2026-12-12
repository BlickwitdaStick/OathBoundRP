'use strict';

/**
 * One sky for everyone: the server's clock and weather.
 *
 * The client sets the hour from the PC's own clock (timeService.ts), so a PC
 * with a wrong clock or time zone saw night while the rest saw day; and each
 * game rolled its own weather. Every SEND_MS each player gets
 *   { now, weather }
 * in the `obSky` property. The client script keeps the offset to the server's
 * clock in storage (timeService.ts adds it) and, outdoors, moves the weather
 * to the server's class when the game's own differs: 0 clear, 1 cloudy,
 * 2 rain (snow where the region has no rain), 3 snow.
 *
 * The weather class changes every SLOT_MS and is the same for every caller
 * in that slot (a hash of the slot number), so a restart does not change it.
 */

const commands = require('./commands');

const PROPERTY = 'obSky';
const SEND_MS = 30 * 1000;
const SLOT_MS = 40 * 60 * 1000;
/** Weighted classes: clear 45%, cloudy 30%, rain 25%. */
const CLASSES = [[0, 45], [1, 30], [2, 25]];

/** Time in the world, after a load, before the weather may change. */
const SETTLE_MS = 15000;

const UPDATE_OWNER = `
  var v = ctx.value;
  if (!v) return;
  var sp = ctx.sp;
  if (v.now !== ctx.state.skyNow) {
    ctx.state.skyNow = v.now;
    sp.storage['oathboundClockOffsetMs'] = v.now - Date.now();
  }
  var t = Date.now();
  // Never during a load: a weather change while the game is still loading
  // the world can close it. Wait until the player has been in the world,
  // with no loading screen, for SETTLE_MS.
  var loading = false;
  try { loading = sp.Ui.isMenuOpen('Loading Menu') || sp.Ui.isMenuOpen('Main Menu'); } catch (e) { loading = true; }
  if (loading) { ctx.state.skyLoadedAt = 0; return; }
  if (!ctx.state.skyLoadedAt) { ctx.state.skyLoadedAt = t; return; }
  if (t - ctx.state.skyLoadedAt < ${SETTLE_MS}) return;
  if (ctx.state.skyWanted === v.weather && t - (ctx.state.skyAt || 0) < 20000) return;
  ctx.state.skyAt = t;
  ctx.state.skyWanted = v.weather;
  try {
    var pl = sp.Game.getPlayer();
    var cell = pl ? pl.getParentCell() : null;
    if (!cell || cell.isInterior()) return;
    var W = sp.Weather;
    var cur = W.getCurrentWeather();
    if (cur && cur.getClassification() === v.weather) return;
    var order = v.weather === 2 ? [2, 3] : v.weather === 3 ? [3, 2] : [v.weather];
    for (var i = 0; i < order.length; i++) {
      if (cur && cur.getClassification() === order[i]) return;
      var w = W.findWeather(order[i]);
      if (w) { w.setActive(false, false); return; }
    }
  } catch (e) {}
`;

let _timer = null;
let _now = () => Date.now();

function api() { return typeof mp === 'undefined' ? null : mp; }

/** The weather class for a moment: one per SLOT_MS, the same on every call. */
function weatherAt(ms) {
  let h = Math.floor(ms / SLOT_MS) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  const total = CLASSES.reduce((s, [, w]) => s + w, 0);
  let roll = h % total;
  for (const [cls, w] of CLASSES) {
    if (roll < w) return cls;
    roll -= w;
  }
  return 0;
}

function skyNow() {
  const now = _now();
  return { now, weather: weatherAt(now) };
}

function sendAll() {
  const m = api();
  if (!m) return 0;
  const value = skyNow();
  let sent = 0;
  for (const actorId of commands.listActiveActorIds()) {
    try { m.set(actorId, PROPERTY, value); sent++; } catch { /* left */ }
  }
  return sent;
}

function initialize() {
  const m = api();
  if (m && typeof m.makeProperty === 'function') {
    m.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER, updateNeighbor: '' });
  }
  if (!_timer) {
    _timer = setInterval(sendAll, SEND_MS);
    if (typeof _timer.unref === 'function') _timer.unref();
  }
  sendAll();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
}

function _setNow(fn) { _now = fn; }

module.exports = { SETTLE_MS, PROPERTY, SEND_MS, SLOT_MS, UPDATE_OWNER, weatherAt, skyNow, sendAll, initialize, shutdown, _setNow };
