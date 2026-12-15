'use strict';

/**
 * Shapes other players can see.
 *
 * Wildshape (Triumvirate), werewolf and vampire lord forms change the
 * caster's race with SetRace on the caster's own game only. SkyMP takes
 * appearance changes only from the race menu, so everyone else kept seeing
 * the old body. Each game reports its player's race; a race that is not
 * playable is a shape, and it goes to the games around that player, which
 * put it on their copy. Back to the character's own race, the copies go
 * back to the race of their base. A playable race is never passed on:
 * changing race stays a race menu thing.
 */

const { createRecordIndex } = require('./core/plugin-record-index');

const PROPERTY = 'obShapeRace';
const EVENT_SOURCE = '_onObRaceReport';

/** Every half second the player's race is checked; it is resent every 10 s. */
const REPORT_SNIPPET = `
  var obRaceLast = 0;
  var obRaceAt = 0;
  var obRaceSentAt = 0;
  ctx.sp.on('update', function () {
    var now = Date.now();
    if (now - obRaceAt < 500) return;
    obRaceAt = now;
    try {
      var p = ctx.sp.Game.getPlayer();
      var r = p ? p.getRace() : null;
      var id = r ? r.getFormID() : 0;
      if (!id) return;
      if (id !== obRaceLast || now - obRaceSentAt > 10000) {
        obRaceLast = id;
        obRaceSentAt = now;
        ctx.sendEvent(id);
      }
    } catch (e) {}
  });
`;

/** On a nearby player's copy: the shape's race, or back to the base race. */
const UPDATE_NEIGHBOR = `
  var a = ctx.refr ? ctx.sp.Actor.from(ctx.refr) : null;
  if (!a) return;
  var want = Number(ctx.value) || 0;
  if (!want) {
    var base = ctx.sp.ActorBase.from(a.getBaseObject());
    var br = base ? base.getRace() : null;
    want = br ? br.getFormID() : 0;
  }
  if (!want) return;
  var cur = a.getRace();
  if (cur && cur.getFormID() === want) return;
  var tries = ctx.sp.storage['obShapeTries'] || {};
  var key = a.getFormID();
  var now = Date.now();
  if (tries[key] && now - tries[key] < 2000) return;
  tries[key] = now;
  ctx.sp.storage['obShapeTries'] = tries;
  var race = ctx.sp.Race.from(ctx.sp.Game.getFormEx(want));
  if (race) a.setRace(race);
`;

let _index = null;
let _mp = () => (typeof mp === 'undefined' ? null : mp);
let _log = console;

/** actorId -> race id shown to others (0 = their own race). */
const _shown = new Map();

function raceIndex() {
  if (!_index) _index = createRecordIndex({ mpApi: _mp, types: ['RACE'], label: 'race', log: (m) => _log.log(m) });
  return _index;
}

function ownRaceOf(actorId) {
  try {
    const app = _mp().get(actorId, 'appearance');
    return app && Number.isInteger(app.raceId) ? app.raceId : null;
  } catch {
    return null;
  }
}

function show(actorId, raceId) {
  if ((_shown.get(actorId) || 0) === raceId) return;
  _shown.set(actorId, raceId);
  try { _mp().set(actorId, PROPERTY, raceId); } catch { /* actor gone */ }
}

/** A game reported the race its player has now. */
async function handleReport(actorId, raceId) {
  if (!Number.isInteger(actorId) || !Number.isInteger(raceId) || raceId <= 0) return;
  const own = ownRaceOf(actorId);
  if (own === raceId) return show(actorId, 0);
  const race = await raceIndex().findById(raceId);
  if (!race || race.type !== 'RACE') return;
  if (race.playable) return show(actorId, 0);
  show(actorId, raceId);
}

function initialize(overrides = {}) {
  if (overrides.mp) _mp = overrides.mp;
  if (overrides.index) _index = overrides.index;
  if (overrides.logger) _log = overrides.logger;
  const api = _mp();
  if (!api) return;
  if (typeof api.makeProperty === 'function') {
    api.makeProperty(PROPERTY, { isVisibleByOwner: false, isVisibleByNeighbors: true, updateOwner: '', updateNeighbor: UPDATE_NEIGHBOR });
  }
  if (typeof api.makeEventSource === 'function') {
    api.makeEventSource(EVENT_SOURCE, REPORT_SNIPPET);
    api[EVENT_SOURCE] = (actorId, raceId) => {
      handleReport(actorId, raceId).catch((err) => _log.error('[race-form] report failed:', err.message));
    };
  }
  raceIndex().get();
}

function shutdown() {
  const api = _mp();
  if (api && api[EVENT_SOURCE]) api[EVENT_SOURCE] = undefined;
  _shown.clear();
}

function _resetForTest() {
  _index = null;
  _mp = () => (typeof mp === 'undefined' ? null : mp);
  _log = console;
  _shown.clear();
}

module.exports = { PROPERTY, EVENT_SOURCE, initialize, shutdown, handleReport, _resetForTest };
