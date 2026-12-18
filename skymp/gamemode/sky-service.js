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
 * Staff can set the hour with /settime: the hours it moves the clock go out
 * as `hourShift` and every game adds them to the hour it works out. The
 * shift lasts until /settime reset or a server restart.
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
  sp.storage['oathboundHourShift'] = Number(v.hourShift) || 0;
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
/** Game hours added to everyone's clock by /settime (0-24). */
let _hourShift = 0;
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
  return { now, weather: weatherAt(now), hourShift: _hourShift };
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

/**
 * The game hour (0-24) at a moment, before any shift: one game day every 12
 * real hours, midnight at 00:00 and 12:00 UTC (timeService.ts in the client).
 */
function baseGameHour(ms) {
  const d = new Date(ms);
  const realHours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  return (realHours % 12) * 2;
}

function gameHourNow() {
  return (baseGameHour(_now()) + _hourShift) % 24;
}

/** "14", "14:30", "2pm", "2:30am" to an hour 0-24, or null. */
function parseHour(text) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(String(text || '').trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  } else if (h > 23) {
    return null;
  }
  return h + min / 60;
}

function formatHour(hour) {
  const total = Math.round(hour * 60) % (24 * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function say(actorId, text) {
  try { commands.sendNotification(actorId, text); } catch { /* gone */ }
}

function canSetTime(actorId) {
  try {
    const admin = require('./admin-service');
    return typeof admin.hasPermission === 'function' && admin.hasPermission(actorId, 'manage_weather');
  } catch { return false; }
}

function handleSetTime(actorId, args) {
  const text = String(args || '').trim().toLowerCase();
  if (!text) {
    say(actorId, `It is ${formatHour(gameHourNow())}.${_hourShift ? ' (Set by staff; /settime reset goes back to the normal clock.)' : ''}`);
    return;
  }
  if (!canSetTime(actorId)) { say(actorId, 'Staff only.'); return; }
  if (text === 'reset') {
    _hourShift = 0;
  } else {
    const hour = parseHour(text);
    if (hour === null) { say(actorId, 'Usage: /settime <hour 0-23 | 14:30 | 2pm> or /settime reset'); return; }
    _hourShift = ((hour - baseGameHour(_now())) % 24 + 24) % 24;
  }
  sendAll();
  console.log(`[sky] ${actorId.toString(16)} set the time to ${formatHour(gameHourNow())} (shift ${_hourShift.toFixed(2)}h)`);
  say(actorId, `Time set to ${formatHour(gameHourNow())} for everyone. The clock runs on from there.`);
}

function commandDefs() {
  return [
    { name: '/settime', handler: handleSetTime, description: '[Staff] Set the time of day for everyone (no hour: show it)', usage: '/settime [hour 0-23 | 14:30 | 2pm | reset]' }
  ];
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
function _setHourShift(h) { _hourShift = h; }

module.exports = { SETTLE_MS, PROPERTY, SEND_MS, SLOT_MS, UPDATE_OWNER, weatherAt, skyNow, sendAll, baseGameHour, gameHourNow, parseHour, formatHour, handleSetTime, commandDefs, initialize, shutdown, _setNow, _setHourShift };
