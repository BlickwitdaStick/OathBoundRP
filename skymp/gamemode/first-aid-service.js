'use strict';

/**
 * Injuries, and treating them with bandages and the like.
 *
 * Two kinds: the Minor, Major and Critical Injury of Blade and Blunt, which
 * lower maximum health and only exist in the player's own game (it reports
 * them, and takes them off once they are treated), and the ones a player picks
 * for a scene in the Soul tab, which change no stats. Others learn of both by
 * examining the player (Actions menu), and can then treat them. What a player
 * can treat alone is in the Soul tab.
 */

const rules = require('./core/first-aid');

const MODULE_ID = 'firstaid';
const RANGE = 250;
const TREAT_MS = 8000;
const CHECK_MS = 1000;
/** How long a healer remembers what they saw. */
const SEEN_MS = 10 * 60000;

const EVENT_SOURCE = '_obInjury';
const PROPERTY = 'obInjuryHealed';
/** The game has this long to take a treated injury off; then the order goes. */
const HEAL_ORDER_MS = 10000;

const SOURCE_SNIPPET = `
  var at = 0, sentAt = 0;
  ctx.sp.on('update', function () {
    try {
      if (Date.now() - at < 1500) return;
      at = Date.now();
      var pl = ctx.sp.Game.getPlayer(), worst = 0;
      if (!pl) return;
      ${JSON.stringify(rules.GAME.map((k) => parseInt(k.spell, 16)))}.forEach(function (id, i) {
        var s = ctx.sp.Spell.from(ctx.sp.Game.getFormFromFile(id, 'BladeAndBlunt.esp'));
        if (s && pl.hasSpell(s)) worst = i + 1;
      });
      // Again now and then: the server may have been started anew.
      if (worst === ctx.state.obInjury && !(worst && at - sentAt > 10000)) return;
      ctx.state.obInjury = worst;
      sentAt = at;
      ctx.sendEvent(worst);
    } catch (e) {}
  });
`;

const HEAL_SNIPPET = `
  var fa = ctx.value;
  if (!fa || !fa.n || ctx.state.obInjuryHealed === fa.n || !ctx.sp) return;
  ctx.state.obInjuryHealed = fa.n;
  try {
    var faP = ctx.sp.Game.getPlayer();
    ${JSON.stringify(rules.GAME.map((k) => parseInt(k.spell, 16)))}.forEach(function (id) {
      var s = ctx.sp.Spell.from(ctx.sp.Game.getFormFromFile(id, 'BladeAndBlunt.esp'));
      if (s && faP.hasSpell(s)) faP.removeSpell(s);
    });
  } catch (e) {}
`;

let _deps = null;
let _on = false;
/** characterId -> [{ id, place, kind }] */
const _injuries = new Map();
/** characterId -> the game's injury they have: { id: 0, kind } */
const _game = new Map();
/** "healer:patient" (characters) -> until when */
const _seen = new Map();
/** Characters healing or being healed right now. */
const _busy = new Set();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    range: require('./core/range-utils'),
    refresh: (actorId) => require('./core/panel-refresh-bus').requestRefresh(actorId, 'soul'),
    pushModal: (actorId, type, data) => require('./core/browser-modal').pushModal(actorId, type, data),
    isDowned: (characterId) => require('./death-service').isDowned(characterId),
    registry: require('./core/interaction-registry'),
    now: Date.now,
    setTimeout,
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const no = (message) => ({ ok: false, message });
const say = (actorId, text) => { try { deps().commands.sendNotification(actorId, text); } catch { /* the player left */ } };
const itemId = (key) => deps().mp().getIdFromDesc(`${rules.ITEMS[key].local.toString(16)}:${rules.PLUGIN}`) >>> 0;
const inventoryOf = (actorId) => deps().mp().get(actorId, 'inventory') || { entries: [] };
const characterOf = (actorId) => { const c = deps().commands.getActiveCharacterData(actorId); return c && c.characterId ? c.characterId : 0; };
const textOf = (injury) => rules.describe(injury.place, injury.kind);
const allOf = (characterId) => [_game.get(characterId), ...(_injuries.get(characterId) || [])].filter(Boolean);
const refOf = (injury) => `injury-${injury.id}`;

async function load(characterId) {
  const rows = await deps().db.query('SELECT id, place, kind FROM character_injuries WHERE character_id = ? ORDER BY id', [characterId]);
  const list = rows.map((r) => ({ id: Number(r.id), place: r.place, kind: r.kind })).filter(textOf);
  _injuries.set(characterId, list);
  return list;
}

const listOf = async (characterId) => _injuries.get(characterId) || load(characterId);

function changed(characterId) {
  const actorId = deps().commands.getActiveActorByCharacterId(characterId);
  if (actorId) deps().refresh(actorId);
}

/** The game says which injury its player has: 0 none, 1 to 3. */
function onReport(actorId, level) {
  const characterId = characterOf(actorId);
  const kind = rules.GAME[Number(level) - 1];
  const had = _game.get(characterId);
  if (!characterId || (kind ? kind.code : null) === (had ? had.kind : null)) return;
  if (kind) _game.set(characterId, { id: 0, kind: kind.code }); else _game.delete(characterId);
  if (kind && !(had && rules.GAME.findIndex((k) => k.code === had.kind) > rules.GAME.indexOf(kind))) {
    say(actorId, `${kind.text}. It needs ${rules.needsText(kind.code)}${kind.alone ? '' : ', and someone else to treat it'}.`);
  }
  deps().refresh(actorId);
}

/** Takes the game's injury off a player. */
function healGame(actorId, characterId) {
  const d = deps();
  _game.delete(characterId);
  d.mp().set(actorId, PROPERTY, { n: d.now() });
  d.setTimeout(() => { try { d.mp().set(actorId, PROPERTY, null); } catch { /* the player left */ } }, HEAL_ORDER_MS);
  d.refresh(actorId);
}

async function add(characterId, place, kind) {
  if (!rules.placeOf(place)) return no('Pick where the injury is.');
  if (!rules.kindOf(kind)) return no('Pick what the injury is.');
  if ((await listOf(characterId)).length >= rules.MAX_INJURIES) return no('You have as many injuries as one body can take.');
  await deps().db.query('INSERT INTO character_injuries (character_id, place, kind) VALUES (?, ?, ?)', [characterId, place, kind]);
  await load(characterId);
  changed(characterId);
  return { ok: true, message: `${rules.describe(place, kind)}. It needs ${rules.needsText(kind)}.` };
}

async function remove(characterId, injuryId) {
  if (!(await listOf(characterId)).some((x) => x.id === injuryId)) return no('You have no such injury.');
  await deps().db.query('DELETE FROM character_injuries WHERE id = ? AND character_id = ?', [injuryId, characterId]);
  await load(characterId);
  changed(characterId);
  return { ok: true, message: 'The injury is gone.' };
}

/** The Soul tab's part. Strings only: that payload carries no numbers. */
async function panelPayload(characterId) {
  if (!_on) return {};
  const list = await load(characterId);
  return {
    injuries: allOf(characterId).map((x) => ({
      ref: refOf(x), text: textOf(x), needs: rules.needsText(x.kind), alone: rules.treatOf(x.kind).alone ? 'yes' : 'no', own: x.id ? 'yes' : 'no'
    })),
    injuryPlaces: rules.PLACES.map(({ code, name }) => ({ code, name })),
    injuryKinds: rules.KINDS.map(({ code, name }) => ({ code, name })),
    injuriesFull: list.length >= rules.MAX_INJURIES ? 'yes' : 'no'
  };
}

/** @returns {Promise<{ok: boolean, message?: string}>} */
async function handlePanel(actorId, type, data) {
  const characterId = characterOf(actorId);
  if (!_on || !characterId) return { ok: true };
  if (type === 'panel:soul:injury:add') return add(characterId, String(data.place || ''), String(data.kind || ''));
  const m = /^injury-(\d{1,10})$/.exec(String(data.ref || ''));
  await listOf(characterId);
  const injury = m && allOf(characterId).find((x) => x.id === Number(m[1]));
  if (!injury) return no('You have no such injury.');
  if (type === 'panel:soul:injury:remove') return remove(characterId, injury.id);
  if (!rules.treatOf(injury.kind).alone) return no('You cannot do this on yourself. Find someone to treat you.');
  return treat(actorId, actorId, injury);
}

async function examine(healerId, patientId) {
  const [healer, patient] = [characterOf(healerId), characterOf(patientId)];
  if (!healer || !patient) return no('They are not here.');
  say(patientId, 'Someone looks you over for injuries.');
  await listOf(patient);
  const list = allOf(patient);
  if (!list.length) return { ok: true, message: 'You find no injuries.' };
  for (const x of list) say(healerId, `${textOf(x)}: needs ${rules.needsText(x.kind)}.`);
  const now = deps().now();
  for (const [key, until] of _seen) if (until < now) _seen.delete(key);
  _seen.set(`${healer}:${patient}`, now + SEEN_MS);
  return { ok: true, message: 'Open the actions again to treat them.' };
}

const hasSeen = (healerId, patientId) => (_seen.get(`${characterOf(healerId)}:${characterOf(patientId)}`) || 0) > deps().now()
  && allOf(characterOf(patientId)).length > 0;

/** Treats the first injury the healer carries everything for. */
async function treatNext(healerId, patientId) {
  if (!hasSeen(healerId, patientId)) return no('Examine them first.');
  const list = allOf(characterOf(patientId));
  const { entries } = inventoryOf(healerId);
  const injury = list.find((x) => !rules.missing(entries, x.kind, itemId).length);
  if (injury) return treat(healerId, patientId, injury);
  return no(`You have not got what this needs: ${[...new Set(list.map((x) => rules.needsText(x.kind)))].join('; ')}.`);
}

function treat(healerId, patientId, injury) {
  const d = deps();
  const [healer, patient] = [characterOf(healerId), characterOf(patientId)];
  const alone = healerId === patientId;
  const lacks = rules.missing(inventoryOf(healerId).entries, injury.kind, itemId);
  if (lacks.length) return no(`You need ${lacks.map((n) => rules.ITEMS[n].name).join(' and ')}.`);
  if (_busy.has(healer) || _busy.has(patient)) return no('Someone is being treated already.');
  if (d.isDowned(healer)) return no('You are in no state to treat anyone.');
  _busy.add(healer).add(patient);

  const done = () => { _busy.delete(healer); _busy.delete(patient); };
  const stop = (text) => {
    done();
    for (const a of new Set([healerId, patientId])) { d.pushModal(a, 'progress', { label: '', ms: 1 }); say(a, text); }
  };
  const together = () => characterOf(healerId) === healer && characterOf(patientId) === patient && !d.isDowned(healer)
    && (alone || d.range.assertRange(healerId, patientId, RANGE).ok);
  const until = d.now() + TREAT_MS;
  const step = async () => {
    try {
      if (!together()) return stop('The treatment is interrupted.');
      if (d.now() < until) { d.setTimeout(step, CHECK_MS); return; }
      if (!allOf(patient).some((x) => x.id === injury.id && x.kind === injury.kind)) return stop('There is nothing left to treat.');
      const inv = inventoryOf(healerId);
      const left = rules.spend(inv.entries, injury.kind, itemId);
      if (!left) return stop('The supplies are gone.');
      // The supplies go first, in the same breath as the check above.
      d.mp().set(healerId, 'inventory', { ...inv, entries: left });
      if (injury.id) await remove(patient, injury.id); else healGame(patientId, patient);
      done();
      say(healerId, `${textOf(injury)}: treated.`);
      if (!alone) say(patientId, `${textOf(injury)}: treated.`);
      say(patientId, 'If it leaves a scar, you can take one in the Soul tab.');
      d.logger.log(`[first-aid] character ${healer} treated ${textOf(injury)} of character ${patient}`);
    } catch (err) {
      done();
      d.logger.error('[first-aid] treating failed:', err.message);
    }
  };
  for (const a of new Set([healerId, patientId])) d.pushModal(a, 'progress', { label: 'Treating the injury', ms: TREAT_MS });
  d.commands.broadcastProximityMessage(healerId, alone ? '* Tends to their own injury.' : '* Tends to someone\'s injury.', 600);
  d.setTimeout(step, CHECK_MS);
  return { ok: true };
}

function registerInteractions() {
  const R = deps().registry;
  const base = { module: MODULE_ID, target: R.TARGET_TYPES.PLAYER, section: 'social', distance: RANGE, audit: R.AUDIT_LEVELS.TRACE, idempotent: false };
  R.register({
    ...base, id: 'firstaid.examine', label: 'Examine injuries', order: 16,
    canSee: async () => true,
    execute: async (ctx) => ({ message: (await examine(ctx.actorId, ctx.target.actorId)).message })
  });
  R.register({
    ...base, id: 'firstaid.treat', label: 'Treat injury', order: 17,
    canSee: async (ctx) => hasSeen(ctx.actorId, ctx.target.actorId),
    execute: async (ctx) => ({ message: (await treatNext(ctx.actorId, ctx.target.actorId)).message })
  });
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  try {
    await d.db.query('SELECT id FROM character_injuries LIMIT 1');
    _on = true;
  } catch (err) {
    d.logger.error('[first-aid] first aid is off until migration-v82-potions-injuries.sql is run:', err.message);
    return;
  }
  const api = d.mp();
  api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: HEAL_SNIPPET, updateNeighbor: '' });
  api.makeEventSource(EVENT_SOURCE, SOURCE_SNIPPET);
  api[EVENT_SOURCE] = (actorId, level) => { try { onReport(Number(actorId) >>> 0, level); } catch (err) { d.logger.error('[first-aid] report failed:', err.message); } };
  registerInteractions();
}

function shutdown() {
  _on = false;
  const api = _deps && _deps.mp();
  if (api) api[EVENT_SOURCE] = undefined;
  for (const m of [_game, _injuries, _seen, _busy]) m.clear();
}

module.exports = { MODULE_ID, TREAT_MS, PROPERTY, EVENT_SOURCE, SOURCE_SNIPPET, HEAL_SNIPPET, onReport, configure, initialize, shutdown, add, remove, panelPayload, handlePanel, examine, hasSeen, treatNext, treat };
