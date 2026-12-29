/**
 * notice-board-service.js — the contract board.
 *
 * Every hold has its own Notice Board (OB_NoticeBoard_Whiterun and so on in
 * Oathbound_Misc.esp, placed by staff with /board place or in the Creation Kit)
 * with its own notices; two boards of one hold show the same. A contract is
 * posted, taken, given up, reported done and paid at a board of its hold. The
 * list of your own contracts shows on every board. The contracts themselves, and the gold held for them, are
 * contracts-service.js.
 */
'use strict';

const crypto = require('crypto');
const { PLUGIN, BOARDS } = require('./core/written-texts');
const placeNames = require('./core/place-names');

const MODULE_ID = 'contracts';
const SUBSCRIBER = 'notice-boards';
const PERMISSION = 'manage_holdstones';
const REACH = 600;
const PLACE_DISTANCE = 120;
const DAYS = Object.freeze([1, 3, 7, 14]);
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_POSTED = 5;
const MAX_TAKEN = 3;
const MAX_REWARD = 100000;
const MAX_TEXT = 800;
const SHOWN = 40;
const RUNNING = "('open', 'accepted', 'delivered', 'disputed')";
const KINDS = Object.freeze({
  mercenary: 'Mercenary work', caravan: 'Caravan', delivery: 'Delivery', bodyguard: 'Bodyguard', crafting: 'Crafting',
  mining: 'Mining', harvest: 'Harvest', hunt: 'Hunt', arcane: 'Arcane', investigation: 'Investigation', generic: 'Other work'
});

let _deps = null;
let _ready = false;
/** actorId -> { ref, hold, characterId }: the board they stand at; ref 0 for staff who opened it from afar */
const _at = new Map();
const _busy = new Set();

function configure(overrides = {}) {
  _deps = {
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    db: require('./database'),
    commands: require('./commands'),
    admin: require('./admin-service'),
    contracts: require('./contracts-service'),
    activationEvents: require('./core/activation-events'),
    pushModal: (...a) => require('./core/browser-modal').pushModal(...a),
    logger: console,
    ...overrides
  };
  return _deps;
}

function deps() { return _deps || configure(); }

const say = (actorId, message) => { try { deps().commands.sendNotification(actorId, message); } catch { /* the player left */ } };
const characterOf = (actorId) => { const c = deps().commands.getActiveCharacterData(actorId); return c && c.characterId ? c : null; };
const isStaff = (actorId) => deps().admin.hasPermission(actorId, PERMISSION);
const get = (formId, property) => { try { return deps().mp().get(formId, property); } catch { return undefined; } };
const fullName = (c) => `${c.firstName || ''} ${c.lastName || ''}`.trim();
const key = () => crypto.randomUUID();
// eslint-disable-next-line no-control-regex
const tidy = (text) => String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();

function tell(characterId, message) {
  const { commands } = deps();
  for (const a of commands.listActiveActorIds()) {
    const c = characterOf(a);
    if (c && c.characterId === characterId) say(a, message);
  }
}

function focus(actorId, on) {
  const api = deps().mp();
  try {
    if (on) api.set(actorId, 'browserVisible', true);
    api.set(actorId, 'browserFocused', Boolean(on));
  } catch { /* the player left */ }
}

// ── Where they stand ────────────────────────────────────────────────────────

const descOf = (board) => `${board.local.toString(16)}:${PLUGIN}`;
const BY_DESC = new Map(BOARDS.map((b) => [descOf(b).toLowerCase(), b]));
const boardOf = (refId) => BY_DESC.get(String(get(refId, 'baseDesc') || '').toLowerCase()) || null;
const nameOf = (hold) => (BOARDS.find((b) => b.hold === hold) || {}).name || null;

/** core/place-names.js calls a hold by its land, a board by its city. */
const LANDS = Object.freeze({
  'whiterun hold': 'whiterun', haafingar: 'solitude', 'the rift': 'riften', eastmarch: 'windhelm', 'the reach': 'markarth',
  'falkreath hold': 'falkreath', hjaalmarch: 'morthal', 'the pale': 'dawnstar', 'winterhold hold': 'winterhold'
});
const PLUGINS = Object.freeze({ 'bsheartland.esm': 'bruma', 'dragonborn.esm': 'raven_rock' });
/** The walled cities are worlds of their own. */
const CITIES = Object.freeze({ '1a26f': 'whiterun', '37edf': 'solitude', '16bb4': 'riften', '1691d': 'windhelm', '16d71': 'markarth' });

/** The board of a hold by what staff typed, or of the land they stand in. */
function boardFor(typed, loc) {
  const word = String(typed || '').toLowerCase().replace(/[^a-z]/g, '');
  if (word) return BOARDS.find((b) => b.hold.replace(/_/g, '') === word) || null;
  const [id, plugin] = String((loc && loc.cellOrWorldDesc) || '').toLowerCase().split(':');
  const land = loc && placeNames.holdAt(loc.cellOrWorldDesc, loc.pos[0], loc.pos[1]);
  const hold = PLUGINS[plugin] || CITIES[id] || LANDS[String(land || '').toLowerCase()];
  return BOARDS.find((b) => b.hold === hold) || null;
}

/** The character, when they still stand at the board they opened. */
function reader(actorId) {
  const c = characterOf(actorId);
  const at = _at.get(actorId);
  if (!c || !at || at.characterId !== c.characterId) return null;
  if (!at.ref) return isStaff(actorId) ? c : null;
  const me = get(actorId, 'locationalData');
  const board = get(at.ref, 'locationalData');
  if (!me || !board || me.cellOrWorldDesc !== board.cellOrWorldDesc || Math.hypot(...me.pos.map((v, i) => v - board.pos[i])) > REACH) {
    say(actorId, 'You are too far from the notice board.');
    deps().pushModal(actorId, 'board:close', {});
    return null;
  }
  return c;
}

// ── What it shows ───────────────────────────────────────────────────────────

const SELECT = `SELECT c.id, c.title, c.category, c.reward, c.status, c.signed_name, c.hold_id, c.expires_at, c.review_until, c.creator_character_id, c.accepted_by_character_id,
    TRIM(CONCAT(w.first_name, ' ', w.last_name)) AS worker
  FROM contracts c LEFT JOIN characters w ON w.id = c.accepted_by_character_id`;

function noticeOf(row, characterId, hold) {
  const mine = row.creator_character_id === characterId;
  const taken = row.accepted_by_character_id === characterId;
  return {
    id: row.id, title: row.title, kind: KINDS[row.category] || KINDS.generic, reward: row.reward, status: row.status, signed: row.signed_name || null,
    until: row.expires_at ? new Date(row.expires_at).getTime() : null, review: row.review_until ? new Date(row.review_until).getTime() : null,
    away: row.hold_id && row.hold_id !== hold ? nameOf(row.hold_id) : null, mine, taken, worker: mine ? row.worker || null : null
  };
}

async function boardData(characterId, hold) {
  const { db } = deps();
  const open = await db.query(`${SELECT} WHERE c.status = 'open' AND c.hold_id = ? AND c.creator_character_id <> ? ORDER BY c.created_at DESC LIMIT ${SHOWN}`, [hold, characterId]);
  const own = await db.query(`${SELECT} WHERE c.status IN ${RUNNING} AND (c.creator_character_id = ? OR c.accepted_by_character_id = ?) ORDER BY c.created_at DESC LIMIT ${SHOWN}`, [characterId, characterId]);
  return { place: nameOf(hold), notices: open.map((r) => noticeOf(r, characterId, hold)), own: own.map((r) => noticeOf(r, characterId, hold)), kinds: KINDS, days: DAYS, maxReward: MAX_REWARD, maxText: MAX_TEXT };
}

async function show(actorId, type = 'board:open') {
  const c = characterOf(actorId);
  const at = _at.get(actorId);
  if (!c || !at) return;
  const data = await boardData(c.characterId, at.hold);
  deps().pushModal(actorId, type, { ...data, name: fullName(c) });
}

async function look(actorId, id) {
  const c = reader(actorId);
  if (!c) return;
  const row = await deps().contracts.getContract(id);
  if (!row || (row.status !== 'open' && row.creator_character_id !== c.characterId && row.accepted_by_character_id !== c.characterId)) return;
  deps().pushModal(actorId, 'board:text', { id: row.id, text: row.description || '' });
}

// ── What is done at it ──────────────────────────────────────────────────────

async function countOf(column, characterId, statuses) {
  const [row] = await deps().db.query(`SELECT COUNT(*) AS n FROM contracts WHERE ${column} = ? AND status IN ${statuses}`, [characterId]);
  return Number(row.n);
}

function fail(actorId, result) {
  const { contracts, logger } = deps();
  if (!contracts.ERROR_MESSAGES[result.code]) logger.warn(`[notice-board] refused: ${result.code}`);
  say(actorId, contracts.ERROR_MESSAGES[result.code] || 'That did not work. Try again.');
}

async function post(actorId, data) {
  const d = deps();
  const c = reader(actorId);
  if (!c) return;
  const { hold } = _at.get(actorId);
  const reward = Number(data.reward);
  const description = tidy(data.text);
  if (!Number.isSafeInteger(reward) || reward < 1 || reward > MAX_REWARD) { say(actorId, `The reward is a whole number from 1 to ${MAX_REWARD} gold.`); return; }
  if (!DAYS.includes(Number(data.days))) { say(actorId, 'Pick how long the notice hangs.'); return; }
  if (!description || description.length > MAX_TEXT) { say(actorId, `Describe the work in up to ${MAX_TEXT} letters.`); return; }
  if (await countOf('creator_character_id', c.characterId, RUNNING) >= MAX_POSTED) { say(actorId, `You can have ${MAX_POSTED} contracts running at once.`); return; }
  const r = await d.contracts.create({
    creatorCharacterId: c.characterId, title: tidy(data.title).replace(/\s+/g, ' ').slice(0, 80), description, category: String(data.kind || 'generic'),
    reward, expiresInMs: Number(data.days) * DAY_MS, idempotencyKey: key()
  });
  if (!r.ok) { fail(actorId, r); return; }
  await d.db.query('UPDATE contracts SET hold_id = ?, signed_name = ? WHERE id = ?', [hold, tidy(data.signed).replace(/\s+/g, ' ').slice(0, 60) || null, r.contractId]);
  say(actorId, `Your notice hangs on the ${nameOf(hold)} board. ${reward} gold is put aside for it.`);
  d.pushModal(actorId, 'board:posted', {});
  await show(actorId, 'board:update');
}

/** action -> [contracts-service function, what the player reads, what the other side reads] */
const ACTIONS = Object.freeze({
  accept: ['accept', 'You take the contract. Report back at this board when the work is done.', (t) => `Your contract "${t}" was taken.`],
  giveup: ['giveUp', 'You hang the contract back on the board.', (t) => `The contract "${t}" was given up and hangs open again.`],
  done: ['deliver', 'You report the work done. You are paid when it is confirmed, or after two days.', (t) => `The work for "${t}" is reported done. Confirm it at the board where you posted it.`],
  pay: ['settle', 'You confirm the work. The reward is paid.', (t) => `You were paid for "${t}".`],
  dispute: ['dispute', 'You contest the work. Staff decide who gets the gold.', (t) => `The one who posted "${t}" says the work is not done. Staff will decide.`],
  cancel: ['cancel', 'You take your notice down and get your gold back.', null]
});

async function act(actorId, action, id) {
  const d = deps();
  const c = reader(actorId);
  if (!c) return;
  const [fn, mine, theirs] = ACTIONS[action];
  const { hold } = _at.get(actorId);
  if (action === 'accept' && await countOf('accepted_by_character_id', c.characterId, "('accepted')") >= MAX_TAKEN) { say(actorId, `You can work on ${MAX_TAKEN} contracts at once.`); return; }
  const before = await d.contracts.getContract(id);
  if (before && before.hold_id && before.hold_id !== hold) { say(actorId, `That contract hangs on the ${nameOf(before.hold_id)} board. Do it there.`); return; }
  const r = await d.contracts[fn]({ contractId: id, actorCharacterId: c.characterId, idempotencyKey: key() });
  if (r.ok) {
    say(actorId, mine);
    const other = before && (before.creator_character_id === c.characterId ? before.accepted_by_character_id : before.creator_character_id);
    if (theirs && other) tell(other, theirs(before.title));
    if (action === 'dispute') d.logger.warn(`[notice-board] contract ${id} is disputed: /board disputes`);
  } else fail(actorId, r);
  await show(actorId, 'board:update');
}

async function once(actorId, what, fn) {
  if (_busy.has(actorId)) return;
  _busy.add(actorId);
  try { await fn(); } catch (err) {
    deps().logger.error(`[notice-board] ${what} failed:`, err.message);
    say(actorId, 'That did not work. Try again.');
  } finally { _busy.delete(actorId); }
}

function open(actorId, ref, hold) {
  const c = characterOf(actorId);
  if (!c) return;
  if (!_ready) { say(actorId, 'The board is empty.'); return; }
  _at.set(actorId, { ref, hold, characterId: c.characterId });
  once(actorId, 'opening', () => show(actorId));
}

function handleActivation(targetId, casterId) {
  const [target, caster] = [Number(targetId) >>> 0, Number(casterId) >>> 0];
  const board = characterOf(caster) && boardOf(target);
  if (!board) return undefined;
  open(caster, target, board.hold);
  return false;
}

function handleUiEvent(actorId, uiEvent) {
  const data = (uiEvent && uiEvent.data) || {};
  const type = String((uiEvent && uiEvent.type) || '').slice(6);
  if (type === 'shown') { if (_at.has(actorId)) focus(actorId, true); return true; }
  if (type === 'close') { _at.delete(actorId); focus(actorId, false); return true; }
  if (type === 'look') { look(actorId, data.id).catch((err) => deps().logger.error('[notice-board] reading failed:', err.message)); return true; }
  if (type === 'post') { once(actorId, 'posting', () => post(actorId, data)); return true; }
  if (Object.prototype.hasOwnProperty.call(ACTIONS, type)) { once(actorId, type, () => act(actorId, type, data.id)); return true; }
  return false;
}

// ── Staff ───────────────────────────────────────────────────────────────────

async function place(actorId, typed) {
  const d = deps();
  const api = d.mp();
  const loc = get(actorId, 'locationalData');
  if (!loc || !Array.isArray(loc.pos)) return 'Could not read your position.';
  const board = boardFor(typed, loc);
  if (!board) return `Which hold is this board for? /board place ${BOARDS.map((b) => b.hold).join(', ')}`;
  const angle = Array.isArray(loc.rot) ? Number(loc.rot[2]) || 0 : 0;
  const rad = (angle * Math.PI) / 180;
  const pos = [loc.pos[0] + Math.sin(rad) * PLACE_DISTANCE, loc.pos[1] + Math.cos(rad) * PLACE_DISTANCE, loc.pos[2]];
  const baseId = api.getIdFromDesc(descOf(board));
  // As holdstone-admin.js: placed at the player, then moved in front of them.
  const made = api.callPapyrusFunction('method', 'ObjectReference', 'PlaceAtMe', { type: 'form', desc: api.getDescFromId(actorId) }, [{ type: 'espm', desc: api.getDescFromId(baseId) }, 1, true, false]);
  const formId = typeof made === 'number' ? made : (made && made.desc ? api.getIdFromDesc(made.desc) : null);
  if (!Number.isInteger(formId)) return 'The board could not be placed.';
  const self = { type: 'form', desc: api.getDescFromId(formId) };
  // The front of the model, with the candle, looks along -X.
  api.callPapyrusFunction('method', 'ObjectReference', 'SetAngle', self, [0, 0, (angle + 270) % 360]);
  api.callPapyrusFunction('method', 'ObjectReference', 'SetPosition', self, pos);
  await d.db.query('INSERT INTO notice_boards (form_id, cell_desc, pos_x, pos_y, pos_z) VALUES (?, ?, ?, ?, ?)', [formId >>> 0, loc.cellOrWorldDesc, ...pos]);
  return `${board.name} Notice Board placed in front of you.`;
}

async function remove(actorId) {
  const d = deps();
  const loc = get(actorId, 'locationalData');
  const rows = loc ? await d.db.query('SELECT form_id, pos_x, pos_y, pos_z FROM notice_boards WHERE cell_desc = ?', [loc.cellOrWorldDesc]) : [];
  const near = rows.map((r) => ({ id: r.form_id, away: Math.hypot(r.pos_x - loc.pos[0], r.pos_y - loc.pos[1], r.pos_z - loc.pos[2]) })).filter((r) => r.away <= REACH).sort((a, b) => a.away - b.away)[0];
  if (!near) return 'No board placed with /board place is near you.';
  d.mp().set(near.id >>> 0, 'isDisabled', true);
  await d.db.query('DELETE FROM notice_boards WHERE form_id = ?', [near.id]);
  return 'Notice board removed.';
}

async function disputes() {
  const rows = await deps().db.query(
    `SELECT c.id, c.title, c.reward, TRIM(CONCAT(p.first_name, ' ', p.last_name)) AS poster, TRIM(CONCAT(w.first_name, ' ', w.last_name)) AS worker
       FROM contracts c JOIN characters p ON p.id = c.creator_character_id LEFT JOIN characters w ON w.id = c.accepted_by_character_id
      WHERE c.status = 'disputed' ORDER BY c.id LIMIT 10`);
  return rows.length ? rows.map((r) => `#${r.id} "${r.title}", ${r.reward} gold: ${r.poster} against ${r.worker}`).join('\n') : 'No contract is disputed.';
}

async function decide(actorId, id, to) {
  const { contracts, logger } = deps();
  const contractId = Number(id);
  const before = await contracts.getContract(contractId);
  if (!before) return 'Usage: /board pay <number> or /board refund <number>';
  const c = characterOf(actorId);
  const r = await contracts.staffClose({ contractId, to, actorCharacterId: c && c.characterId, idempotencyKey: key() });
  if (!r.ok) return contracts.ERROR_MESSAGES[r.code] || `Refused: ${r.code}`;
  logger.log(`[notice-board] staff character ${c.characterId} closed contract ${contractId}: gold to the ${to}`);
  tell(before.creator_character_id, to === 'worker' ? `Staff paid out your contract "${before.title}".` : `Staff closed your contract "${before.title}". You have your gold back.`);
  if (before.accepted_by_character_id) tell(before.accepted_by_character_id, to === 'worker' ? `Staff paid you for "${before.title}".` : `Staff closed the contract "${before.title}" without pay.`);
  return to === 'worker' ? `Contract #${contractId}: the worker is paid.` : `Contract #${contractId}: the gold went back to the one who posted it.`;
}

async function command(actorId, args) {
  if (!isStaff(actorId)) { say(actorId, 'Permission denied.'); return; }
  const [what, ...words] = String(args || '').trim().toLowerCase().split(/\s+/);
  const id = words[0];
  const run = {
    place: () => place(actorId, words.join(' ')), remove: () => remove(actorId), disputes, pay: () => decide(actorId, id, 'worker'), refund: () => decide(actorId, id, 'poster'),
    open: () => {
      const board = boardFor(words.join(' '), get(actorId, 'locationalData'));
      if (!board) return `Which hold? /board open ${BOARDS.map((b) => b.hold).join(', ')}`;
      open(actorId, 0, board.hold);
      return null;
    }
  };
  if (!Object.prototype.hasOwnProperty.call(run, what)) { say(actorId, 'Usage: /board place [hold], remove, open [hold], disputes, pay <number>, refund <number>'); return; }
  try {
    const answer = await run[what]();
    if (answer) say(actorId, answer);
  } catch (err) {
    deps().logger.error(`[notice-board] /board ${what} failed:`, err.message);
    say(actorId, `That failed: ${err.message}`);
  }
}

function commandDefs() {
  return [{ name: '/board', handler: command, description: '[Staff] Notice boards: place, remove, open, disputes, pay or refund a contract', usage: '/board <place|remove|open|disputes|pay|refund> [hold or number]' }];
}

async function initialize(overrides = {}) {
  const d = configure(overrides);
  d.activationEvents.subscribe(SUBSCRIBER, handleActivation);
  if (typeof d.commands.onCharacterRemoved === 'function') d.commands.onCharacterRemoved((a) => _at.delete(a));
  try {
    const [boards] = await d.db.query('SELECT COUNT(*) AS n FROM notice_boards');
    await d.db.query('SELECT signed_name, hold_id FROM contracts LIMIT 1');
    _ready = true;
    d.logger.log(`[notice-board] ${boards.n} board(s) placed by staff.`);
  } catch (err) { d.logger.error('[notice-board] boards are off until migration-v84-letters-boards.sql is run:', err.message); return; }
  d.contracts.initContractsService();
}

function shutdown() {
  const d = deps();
  d.activationEvents.unsubscribe(SUBSCRIBER);
  d.contracts.shutdownContractsService();
  _ready = false;
  _at.clear();
  _busy.clear();
}

module.exports = { MODULE_ID, PERMISSION, KINDS, DAYS, REACH, configure, initialize, shutdown, handleActivation, handleUiEvent, command, commandDefs };
