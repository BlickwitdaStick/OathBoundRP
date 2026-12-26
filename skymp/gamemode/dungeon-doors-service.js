/**
 * dungeon-doors-service.js — no dungeon shuts players out for good
 *
 * Levers, plates, buttons and most puzzles work by themselves: the server runs
 * their scripts. What is left is in data/dungeon-doors.json
 * (tools/places/build-dungeon-doors.js):
 *
 *   open   gates and bridges only a quest moved. They are moved once, when the
 *          first player after a server start comes into the room.
 *   press  levers that do not reach their gate. Pulling one opens it.
 *   claws  dragon claw doors whose claw nobody can get. Whoever uses the
 *          keyhole without it finds the claw there; the rings still have to be
 *          turned to the signs on it.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MODULE_ID = 'dungeon-doors';
const DATA_PATH = path.join(__dirname, 'data', 'dungeon-doors.json');
const TICK_MS = 2000;

let _deps = null;
let _timer = null;
let _data = { open: {}, press: {}, claws: {} };
/** rooms whose gates were moved since the server started */
const _opened = new Set();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    data: () => JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')),
    activationEvents: require('./core/activation-events'),
    notify: (actorId, text) => require('./commands').sendNotification(actorId, text),
    logger: console,
    ...overrides
  };
  return _deps;
}
const deps = () => _deps || configure();

function _get(id, prop) {
  try { return deps().mp().get(id, prop); } catch { return undefined; }
}

const _form = (desc) => ({ type: 'form', desc });

function _move([gate, by, animation], actorId) {
  const m = deps().mp();
  try {
    m.get(m.getIdFromDesc(gate), 'pos'); // loads it
    if (animation) m.callPapyrusFunction('method', 'ObjectReference', 'PlayAnimation', _form(gate), [animation]);
    else {
      if (by) m.get(m.getIdFromDesc(by), 'pos');
      m.callPapyrusFunction('method', 'ObjectReference', 'Activate', _form(gate), [_form(by || m.getDescFromId(actorId)), false]);
    }
    return true;
  } catch (err) {
    deps().logger.error(`[dungeon-doors] ${gate} did not move: ${err.message}`);
    return false;
  }
}

function tick() {
  const online = _get(0, 'onlinePlayers');
  for (const actorId of Array.isArray(online) ? online : []) {
    const at = _get(actorId, 'locationalData');
    const gates = at && _data.open[at.cellOrWorldDesc];
    if (!gates || _opened.has(at.cellOrWorldDesc)) continue;
    _opened.add(at.cellOrWorldDesc);
    for (const gate of gates) _move(gate, actorId);
  }
}

/** activation-events subscriber: false consumes the activation. */
function handleActivation(targetId, casterId) {
  const target = Number(targetId) >>> 0;
  const caster = Number(casterId) >>> 0;
  if (!target || !caster || target >= 0xff000000) return undefined;
  const m = deps().mp();
  let desc;
  try { desc = m.getDescFromId(target); } catch { return undefined; }
  if (_data.press[desc]) for (const gate of _data.press[desc]) _move(gate, caster);
  const claw = _data.claws[desc];
  if (!claw) return undefined;
  const baseId = m.getIdFromDesc(claw);
  const inventory = _get(caster, 'inventory');
  if (!inventory || !Array.isArray(inventory.entries) || inventory.entries.some((e) => e.baseId === baseId)) return undefined;
  try {
    m.callPapyrusFunction('method', 'ObjectReference', 'AddItem', _form(m.getDescFromId(caster)), [{ type: 'espm', desc: claw }, 1, false]);
  } catch (err) {
    deps().logger.error(`[dungeon-doors] claw for ${desc}: ${err.message}`);
    return undefined;
  }
  deps().notify(caster, 'A dragon claw is still in the keyhole. You take it: turn the rings to the signs on its palm.');
  return false;
}

function start(overrides) {
  if (overrides) configure(overrides);
  try {
    _data = { open: {}, press: {}, claws: {}, ...deps().data() };
  } catch (err) {
    deps().logger.error(`[dungeon-doors] ${DATA_PATH}: ${err.message}. Quest gates stay shut.`);
    return;
  }
  deps().activationEvents.subscribe(MODULE_ID, handleActivation);
  _timer = setInterval(() => { try { tick(); } catch (err) { deps().logger.error('[dungeon-doors] tick failed:', err.message); } }, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function stop() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  if (_deps) _deps.activationEvents.unsubscribe(MODULE_ID);
  _opened.clear();
  _data = { open: {}, press: {}, claws: {} };
  _deps = null;
}

module.exports = { configure, start, stop, tick, handleActivation };
