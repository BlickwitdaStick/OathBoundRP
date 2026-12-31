'use strict';

/**
 * One sky for everyone: the server's clock and weather.
 *
 * The hour, day and month are those of the US East, a game day is a real day,
 * and 2026 is 4E 225. The clock at the top right of the HUD shows them
 * (skymp/ui/index.html, window.handleClock).
 *
 * The client sets the hour from the PC's own clock (timeService.ts), so a PC
 * with a wrong clock or time zone saw night while the rest saw day; and each
 * game rolled its own weather. Every SEND_MS each player gets
 *   { now, weather }
 * in the `obSky` property. The client script keeps the offset to the server's
 * clock in storage (timeService.ts adds it) and, outdoors, sets the weather
 * of the server's class: 0 clear, 1 cloudy, 2 rain (snow in the snowy regions,
 * `cold`), 3 snow. In Skyrim that is one certain weather, held
 * until the class changes, so a city and the land outside its gate have the
 * same sky. Weather.FindWeather gives the first of its class in the region's
 * list: for rain that is TESTCloudyRain, which is orange at dusk, and for
 * cloudy a fog. What staff set with /weather goes out the same way.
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

/** Time in the world before the weather may change: after coming in, and after a door. */
const SETTLE_MS = 15000;
const DOOR_SETTLE_MS = 3000;

/**
 * SkyrimClear, SkyrimCloudySN, SkyrimStormRainTU, SkyrimOvercastSnow: picked by
 * eye in the game, most others of Cathedral Weathers are orange at dusk.
 */
const WEATHERS = [0x81a, 0x10a245, 0x10a241, 0x4d7fb];
/** SkyrimOvercastRainFF: a better rain by day, but orange too once dusk begins. */
const DAY_RAIN = { id: 0x10a23d, from: 9.5, to: 14.5 };
/** Tamriel, Whiterun, Dragonsreach's porch, Riften, Markarth, Solitude, Windhelm. */
const WORLDS = [0x3c, 0x1a26f, 0x46033, 0x16bb4, 0x16d71, 0x37edf, 0x1691d];
const WINDHELM = 0x1691d;
/** Regions of data/survival-data.json where it snows instead of raining. */
const SNOWY = ['WeatherSnow', 'WeatherMountains', 'WeatherMountainsNoPrecip', 'WeatherWinterhold', 'WeatherSkuldafn', 'WeatherWindhelm', 'DLC01VampCastleStorm'];
/** If the game puts another weather in place of ours, ours comes back after this long. */
const AGAIN_MS = 5000;

const UPDATE_OWNER = `
  var v = ctx.value;
  if (!v) return;
  var sp = ctx.sp;
  sp.storage['oathboundHourShift'] = Number(v.hourShift) || 0;
  if (v.now !== ctx.state.skyNow) {
    ctx.state.skyNow = v.now;
    sp.storage['oathboundClockOffsetMs'] = v.now - Date.now();
    try { sp.browser.executeJavaScript('window.handleClock && window.handleClock(' + JSON.stringify(v.clock) + ')'); } catch (e) {}
  }
  var t = Date.now();
  // Never during a load: a weather change while the game is still loading
  // the world can close it. Wait until the player has been in the world,
  // with no loading screen, for SETTLE_MS.
  var loading = false;
  try { loading = sp.Ui.isMenuOpen('Loading Menu') || sp.Ui.isMenuOpen('Main Menu'); } catch (e) { loading = true; }
  if (loading) { ctx.state.skyLoadedAt = 0; ctx.state.skyWanted = null; return; }
  if (!ctx.state.skyLoadedAt) { ctx.state.skyLoadedAt = t; return; }
  if (t - ctx.state.skyLoadedAt < (ctx.state.skySettled ? ${DOOR_SETTLE_MS} : ${SETTLE_MS})) return;
  ctx.state.skySettled = true;
  if (t - (ctx.state.skyLookedAt || 0) < 1000) return;
  ctx.state.skyLookedAt = t;
  try {
    var pl = sp.Game.getPlayer();
    var cell = pl ? pl.getParentCell() : null;
    if (!cell) return;
    var W = sp.Weather;
    var world = cell.isInterior() ? null : pl.getWorldSpace();
    var worldId = world ? world.getFormID() : 0;
    var ours = ${JSON.stringify(WORLDS)}.indexOf(worldId) !== -1;
    // Rooms with a sky and other worlds have weather of their own.
    if (!ours && ctx.state.skyHeld) { ctx.state.skyHeld = false; W.releaseOverride(); }
    if (!world) { ctx.state.skyWanted = null; return; }
    var cur = W.getCurrentWeather();
    if (ours) {
      var cls = v.weather === 2 && (v.cold || worldId === ${WINDHELM}) ? 3 : v.weather;
      var id = v.formId || ${JSON.stringify(WEATHERS)}[cls];
      var hour = v.clock ? v.clock.seconds / 3600 : 0;
      if (cls === 2 && !v.formId && hour >= ${DAY_RAIN.from} && hour < ${DAY_RAIN.to}) id = ${DAY_RAIN.id};
      var first = !ctx.state.skyWanted;
      if (ctx.state.skyWanted === id && ((cur && cur.getFormID() === id) || t - ctx.state.skyAt < ${AGAIN_MS})) return;
      var wanted = W.from(sp.Game.getFormEx(id));
      if (!wanted) return;
      var lost = ctx.state.skyWanted === id;
      ctx.state.skyWanted = id;
      ctx.state.skyAt = t;
      ctx.state.skyHeld = true;
      // Just through a door: at once, or the old sky stays for a while.
      if (first || lost) wanted.forceActive(true); else wanted.setActive(true, false);
      return;
    }
    if (t - (ctx.state.skyAt || 0) < 20000) return;
    ctx.state.skyAt = t;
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
  const value = { now, weather: weatherAt(now), hourShift: _hourShift, clock: clockAt(now) };
  const staff = require('./weather-service').getInstance().getState();
  if (staff.mode === 'forced') {
    if (staff.formId) value.formId = staff.formId;
    else value.weather = staff.classification;
  }
  return value;
}

let _regions = null;

/** Whether it snows where the player is when it rains elsewhere. */
function isCold(m, actorId) {
  try {
    const needs = require('./core/survival-needs');
    if (!_regions) _regions = needs.prepareRegions(require('./data/survival-data.json').regions);
    const at = m.get(actorId, 'locationalData');
    const world = m.getIdFromDesc(at.cellOrWorldDesc) >>> 0;
    const [x, y] = at.pos;
    const here = needs.regionsAt(_regions, world, x, y);
    return SNOWY.some((r) => here.has(r));
  } catch { return false; }
}

function sendAll() {
  const m = api();
  if (!m) return 0;
  const value = skyNow();
  let sent = 0;
  for (const actorId of commands.listActiveActorIds()) {
    try { m.set(actorId, PROPERTY, { ...value, cold: isCold(m, actorId) }); sent++; } catch { /* left */ }
  }
  return sent;
}

/** Real 2026 is 4E 225 (timeService.ts in the client). */
const YEARS_BACK = 2026 - 225;

// US daylight saving: second Sunday of March 2:00 to first Sunday of November 2:00, local.
function easternOffsetHours(ms) {
  const year = new Date(ms).getUTCFullYear();
  const nthSunday = (month, n) => 1 + ((7 - new Date(Date.UTC(year, month, 1)).getUTCDay()) % 7) + (n - 1) * 7;
  const start = Date.UTC(year, 2, nthSunday(2, 2), 7);
  const end = Date.UTC(year, 10, nthSunday(10, 1), 6);
  return ms >= start && ms < end ? -4 : -5;
}

/** The moment in the US East, read with the getUTC functions. */
function eastern(ms) { return new Date(ms + easternOffsetHours(ms) * 3600000); }

/** The game hour (0-24) at a moment, before any shift. */
function baseGameHour(ms) {
  const d = eastern(ms);
  return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
}

/** What the HUD shows: seconds of the day, day, month (0 is Morning Star) and year. */
function clockAt(ms) {
  const d = eastern(ms);
  const month = d.getUTCMonth();
  return {
    seconds: Math.floor(((baseGameHour(ms) + _hourShift) % 24) * 3600 + 0.5) % 86400,
    // Sun's Dawn has 28 days.
    day: month === 1 ? Math.min(d.getUTCDate(), 28) : d.getUTCDate(),
    month,
    year: d.getUTCFullYear() - YEARS_BACK
  };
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

module.exports = { SETTLE_MS, WEATHERS, PROPERTY, SEND_MS, SLOT_MS, UPDATE_OWNER, weatherAt, skyNow, sendAll, baseGameHour, clockAt, gameHourNow, parseHour, formatHour, handleSetTime, commandDefs, initialize, shutdown, _setNow, _setHourShift };
