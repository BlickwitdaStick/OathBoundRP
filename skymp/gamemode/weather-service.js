/**
 * weather-service.js - server-wide weather, set by staff, synced to everyone.
 *
 * The server owns one state. Every online client gets it through the
 * `serverWeather` property and forces its local Skyrim weather to match.
 * Clients are re-sent the state on a timer because loading screens and cell
 * changes make Skyrim pick its own weather again.
 *
 * State is in memory: after a server restart the weather is back on 'auto'.
 */
'use strict';

const PROPERTY = 'serverWeather';
const REASSERT_MS = 60 * 1000;
/** How often players who just came in are looked for. */
const ARRIVALS_MS = 5 * 1000;

// Weather.findWeather(classification): 0 pleasant, 1 cloudy, 2 rainy, 3 snow.
const PRESETS = {
  clear: 0, sunny: 0,
  cloudy: 1, overcast: 1,
  rain: 2, rainy: 2, storm: 2,
  snow: 3, snowy: 3
};

const UPDATE_OWNER_SNIPPET = `
  const v = ctx.value;
  if (!v || v.bySky || !ctx.sp || ctx.state.serverWeatherSentAt === v.sentAt) return;
  ctx.state.serverWeatherSentAt = v.sentAt;
  const sp = ctx.sp;
  try {
    if (v.mode === 'auto') { sp.Weather.releaseOverride(); return; }
    const w = v.formId
      ? sp.Weather.from(sp.Game.getForm(v.formId))
      : sp.Weather.findWeather(v.classification);
    if (w) w.forceActive(true);
  } catch (e) { /* weather is cosmetic: never break the client */ }
`;

function createWeatherService({ commands, admin, mpApi, log = console }) {
  let state = { mode: 'auto', label: 'auto' };
  let timer = null;
  let arrivalsTimer = null;
  /** Players who already have the current weather. */
  const synced = new Set();

  function payload() {
    // With the sky service on, that one sets the weather (sky-service.js).
    const bySky = process.env.ENABLE_SKY === 'true' || undefined;
    // By name: the first rain and cloudy of a region's list are an orange test weather and a fog.
    const formId = state.formId || (state.mode === 'forced' ? require('./sky-service').WEATHERS[state.classification] : undefined);
    return JSON.parse(JSON.stringify({ ...state, formId, bySky, sentAt: Date.now() + Math.random() }));
  }

  function sendTo(actorId) {
    const api = mpApi();
    if (!api) return;
    try { api.set(actorId, PROPERTY, payload()); synced.add(actorId); }
    catch (err) { log.error(`[weather] send to 0x${actorId.toString(16)} failed:`, err.message); }
  }

  function broadcast() {
    for (const actorId of commands.listActiveActorIds()) sendTo(actorId);
  }

  /**
   * The value is saved with the character, so someone coming in would keep the
   * weather of their last visit: everyone new gets the current one.
   */
  function syncArrivals() {
    const online = new Set(commands.listActiveActorIds());
    for (const id of synced) if (!online.has(id)) synced.delete(id);
    for (const id of online) if (!synced.has(id)) sendTo(id);
  }

  /** '0x0010A236' or 'clear' -> new state, or { error }. */
  function parseWeather(arg) {
    const text = String(arg || '').trim().toLowerCase();
    if (text === 'auto' || text === 'default' || text === 'off') return { mode: 'auto', label: 'auto' };
    if (Object.prototype.hasOwnProperty.call(PRESETS, text)) {
      return { mode: 'forced', classification: PRESETS[text], label: text };
    }
    const hex = /^(0x)?([0-9a-f]{1,8})$/i.exec(text);
    if (hex && /^0x/i.test(text)) {
      return { mode: 'forced', formId: parseInt(hex[2], 16), label: `0x${hex[2]}` };
    }
    return { error: 'Use: clear, cloudy, rain, snow, auto, or a weather FormID like 0x0010A236.' };
  }

  async function setWeather(actorId, arg) {
    if (!admin.hasPermission(actorId, 'manage_weather')) {
      commands.sendNotification(actorId, '[Staff] Permission denied.');
      return false;
    }
    const next = parseWeather(arg);
    if (next.error) { commands.sendNotification(actorId, `[Staff] ${next.error}`); return false; }

    state = next;
    broadcast();
    if (process.env.ENABLE_SKY === 'true') require('./sky-service').sendAll();

    const me = commands.getActiveCharacterData(actorId);
    await admin.auditLog(me?.accountId, null, 'staff:setWeather',
      `role=${admin.getRole(actorId)} weather=${state.label}`);
    log.log(`[weather] ${actorId.toString(16)} set weather to ${state.label}`);
    commands.sendNotification(actorId, `[Staff] Server weather set to ${state.label} for ${commands.listActiveActorIds().length} player(s).`);
    return true;
  }

  function start() {
    if (timer) return;
    const api = mpApi();
    if (api && typeof api.makeProperty === 'function') {
      api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
    }
    timer = setInterval(() => { if (state.mode !== 'auto') broadcast(); }, REASSERT_MS);
    arrivalsTimer = setInterval(syncArrivals, ARRIVALS_MS);
    if (timer.unref) timer.unref();
    if (arrivalsTimer.unref) arrivalsTimer.unref();
  }
  function stop() {
    if (timer) clearInterval(timer);
    if (arrivalsTimer) clearInterval(arrivalsTimer);
    timer = null;
    arrivalsTimer = null;
    synced.clear();
  }

  return { setWeather, sendTo, broadcast, syncArrivals, parseWeather, start, stop, getState: () => state };
}

let _instance = null;

function getInstance() {
  if (!_instance) {
    _instance = createWeatherService({
      commands: require('./commands'),
      admin: require('./admin-service'),
      mpApi: () => (typeof mp !== 'undefined' ? mp : null)
    });
  }
  return _instance;
}

function initWeatherService() {
  getInstance().start();
  console.log('[weather] Server weather sync ready.');
}

function shutdownWeatherService() {
  if (_instance) _instance.stop();
}

module.exports = {
  PROPERTY, UPDATE_OWNER_SNIPPET, PRESETS,
  createWeatherService, getInstance, initWeatherService, shutdownWeatherService
};
