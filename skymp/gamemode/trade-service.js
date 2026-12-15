/**
* trade-service.js — player-to-player trading, authoritative on the server
*
* ─── What existed before ────────────────────────────────────────────────────
*
* 90 lines of code that handled the **invitation** and stored `{initiatorId, targetId,
* status}` in a `Map`. There was no support for offers, confirmations, revalidation,
* transactions, timeouts, or cleanup upon disconnection—in fact, the header itself
* noted that the actual transfer logic "was never written." See
* `docs/research/INVENTORY_TRADE_CRAFTING_AUDIT.md` §12. 
*
* ─── The governing rule for this file ───────────────────────────────────────
*
* > **Confirmation applies to a specific offer, not the session itself.**
*
* Any change to an offer increments the session's `version` and invalidates both
* existing confirmations. Without this, a classic scam becomes possible: Player A
* confirms an offer (X), Player B swaps it for a different offer (Y) and confirms,
* leading Player A to finalize a deal they never actually saw. This is the same
* reason why `canSee` does not grant authorization within the Interaction
* Framework—what was visible a moment ago does not constitute valid
* authorization now. 
*
* The commit process **revalidates everything from scratch** (distance, state,
* ownership) and processes both sides within a single `inventory.exchange`
* operation. A trade where only one side commits is effectively a donation. 
*
* ─── State: PARKED ──────────────────────────────────────────────────────────
*
* This module is defined in `phase0-basic.js` under the `ENABLE_TRADE_SERVICE`
* flag, which defaults to `false`. It has no CEF-based UI; the chat commands
* listed below serve as the entire interface, and `trade.request` is the only
* registered interaction. None of this was executed in an actual session — the same caveat that applies to the same statement
* in `INTERACTION_FRAMEWORK.md`. 
*
* ─── Gold ───────────────────────────────────────────────────────────────────
*
* §11 of the request: exchanging gold **is possible but not yet implemented**. When it is added,
* it should be handled via the `tx.*` primitives from `core/transaction-service` within the same
* `exchange` transaction — something that `core/inventory.js` does not currently expose, because
* allowing an item API to also "modify gold" is how the `economy-service`
* originally began. See `docs/gameplay/TRADE_SYSTEM.md` §7. 
*/

const commands = require('./commands');
const inventory = require('./core/inventory');
const rangeUtils = require('./core/range-utils');
const actionPolicy = require('./core/action-policy');
const interactionRegistry = require('./core/interaction-registry');

const MODULE = 'trade';

/**
* Trade range, in Skyrim units. 
*
* Same as the range for normal conversation, due to `market-stalls`: anyone who
* can hold a conversation can also trade. Picking an arbitrary number here
* would reintroduce the very issue that `core/proximity-ranges.js` was created
* to fix. 
*/
const TRADE_RANGE = require('./core/proximity-ranges').RANGES.say;

/** An idle exchange dies. §12 of the specification: a timeout is mandatory. */
const SESSION_TTL_MS = 3 * 60 * 1000;

/** An unaccepted invitation expires before the session: it’s just a tap on the shoulder. */
const INVITE_TTL_MS = 45 * 1000;

/** Limit per side. `core/inventory` has its own (32 in total for both legs). */
const MAX_ITEMS_PER_SIDE = 12;

/**
* The state machine. 
*
* The `COMMITTING` state is not merely decorative: it prevents a second
* `/tradeconfirm` request—arriving while a transaction is already in progress—from
* re-entering the `exchange` logic. While the idempotency of `core/inventory`
* would already safeguard the database, this state protects the **session**—which
* resides in memory—where the `requestId` mechanism does not reach. 
*/
const STATES = Object.freeze({
  REQUESTED: 'REQUESTED',
  ACTIVE: 'ACTIVE',
  COMMITTING: 'COMMITTING',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED'
});

// ─────────────────────────────────────────────────────────────────────────────
// Session logging
// ─────────────────────────────────────────────────────────────────────────────

/** @type {Map<string, object>} sessionId → sessão */
const _sessions = new Map();

/** @type {Map<number, string>} actorId → sessionId. Index, not authority. */
const _byActor = new Map();

function now() {
  return Date.now();
}

function notify(actorId, message) {
  commands.sendNotification(actorId, message);
}

/**
* An actor's active session, which may have already exceeded its expiration time. 
*
* Expiration occurs **upon access** (reading), rather than via a `setInterval`. A timer
* would need to be explicitly cleared during the module's `shutdown` phase and would
* represent an additional entity that persists beyond the module's lifecycle; 
* "lazy" expiration, by contrast, has no independent lifecycle. The trade-off is that
* an abandoned session will continue to occupy memory until it is accessed—which is
* why the `sweep()` method exists, to be called during `shutdown`. 
*
* @param {number} actorId
* @returns {object|null}
*/
function sessionOf(actorId) {
  const id = _byActor.get(actorId);
  if (!id) return null;

  const session = _sessions.get(id);
  if (!session) {
    _byActor.delete(actorId);
    return null;
  }

  const prazo = session.state === STATES.REQUESTED ? INVITE_TTL_MS : SESSION_TTL_MS;
  if (now() - session.touchedAt > prazo) {
    finish(session, STATES.EXPIRED);
    notify(session.a.actorId, 'The trade expired.');
    notify(session.b.actorId, 'The trade expired.');
    return null;
  }
  return session;
}

/** Ends the session and releases both indices. */
function finish(session, state) {
  session.state = state;
  _sessions.delete(session.id);
  if (_byActor.get(session.a.actorId) === session.id) _byActor.delete(session.a.actorId);
  if (_byActor.get(session.b.actorId) === session.id) _byActor.delete(session.b.actorId);
}

/** The side of the session that corresponds to this actor, and the other one. */
function sidesOf(session, actorId) {
  return session.a.actorId === actorId
    ? { eu: session.a, outro: session.b }
    : { eu: session.b, outro: session.a };
}

/**
* Any change to an offer invalidates both confirmations. See §10 of the request. 
*
* The `version` is also included in the commit's `requestId`: if someone were
* able to trigger two commits for different versions, they would have different
* idempotency keys—which is precisely why the `COMMITTING` state exists. 
*/
function touch(session) {
  session.version += 1;
  session.a.confirmedVersion = null;
  session.b.confirmedVersion = null;
  session.touchedAt = now();
}

// ─────────────────────────────────────────────────────────────────────────────
// Fluxo
// ─────────────────────────────────────────────────────────────────────────────

/**
* A requests an exchange with B.
*
* @param {number} actorId
* @param {number} targetActorId
*/
function requestTrade(actorId, targetActorId) {
  const eu = commands.getActiveCharacterData(actorId);
  if (!eu) return false;

  if (!Number.isSafeInteger(targetActorId) || targetActorId <= 0 || targetActorId === actorId) {
    notify(actorId, 'Invalid target.');
    return false;
  }

  const alvo = commands.getActiveCharacterData(targetActorId);
  if (!alvo) {
    notify(actorId, 'That person is not available.');
    return false;
  }

  if (sessionOf(actorId)) {
    notify(actorId, 'You are already in a trade.');
    return false;
  }
  if (sessionOf(targetActorId)) {
    notify(actorId, 'That person is already in a trade.');
    return false;
  }

  const alcance = rangeUtils.assertRange(actorId, targetActorId, TRADE_RANGE);
  if (!alcance.ok) {
    notify(actorId, alcance.reason || 'Target out of range.');
    return false;
  }

  const session = {
    id: `trade-${inventory.newRequestId('t').slice(2)}`,
    state: STATES.REQUESTED,
    version: 0,
    createdAt: now(),
    touchedAt: now(),
    a: { actorId, characterId: eu.characterId, items: new Map(), confirmedVersion: null },
    b: { actorId: targetActorId, characterId: alvo.characterId, items: new Map(), confirmedVersion: null }
  };

  _sessions.set(session.id, session);
  _byActor.set(actorId, session.id);
  _byActor.set(targetActorId, session.id);

  notify(actorId, 'Trade invitation sent.');
  notify(targetActorId, 'Someone wants to trade with you. /tradeaccept to open it.');
  commands.broadcastProximityMessage(actorId, '* holds out a hand, offering a deal.', 500);
  console.log(`[trade] ${session.id}: ${eu.characterId} -> ${alvo.characterId}`);
  return true;
}

/** B aceita o convite. */
function acceptTrade(actorId) {
  const session = sessionOf(actorId);
  if (!session || session.state !== STATES.REQUESTED) {
    notify(actorId, 'No pending trade invitation.');
    return false;
  }
  // Quem convidou não aceita o próprio convite.
  if (session.a.actorId === actorId) {
    notify(actorId, 'Waiting for the other person to accept.');
    return false;
  }

  session.state = STATES.ACTIVE;
  session.touchedAt = now();
  notify(session.a.actorId, 'Trade open. /tradeadd <baseId> <quantity> to offer items.');
  notify(session.b.actorId, 'Trade open. /tradeadd <baseId> <quantity> to offer items.');
  return true;
}

/**
* Adds an item to (or removes one from, if the quantity is negative) the offer itself. 
*
* Ownership **is not established here as an authoritative check**—it is established
* at the commit stage, within the transaction, via `FOR UPDATE`. The check below
* exists solely to provide the appropriate feedback at the right time: offering
* items one does not possess, only to discover it three minutes later during
* finalization, is the kind of silent failure that causes players to abandon
* the system. 
*/
async function addItem(actorId, baseId, quantity) {
  const session = sessionOf(actorId);
  if (!session || session.state !== STATES.ACTIVE) {
    notify(actorId, 'You are not in an open trade.');
    return false;
  }

  if (!Number.isSafeInteger(baseId) || baseId <= 0) {
    notify(actorId, 'Invalid FormID.');
    return false;
  }
  if (!Number.isSafeInteger(quantity) || quantity === 0) {
    notify(actorId, 'Invalid quantity.');
    return false;
  }

  const { eu } = sidesOf(session, actorId);
  const atual = eu.items.get(baseId) || 0;
  const novo = atual + quantity;

  if (novo < 0) {
    notify(actorId, 'You did not offer that many.');
    return false;
  }
  if (novo === 0) {
    eu.items.delete(baseId);
  } else {
    if (!eu.items.has(baseId) && eu.items.size >= MAX_ITEMS_PER_SIDE) {
      notify(actorId, `At most ${MAX_ITEMS_PER_SIDE} item types per side.`);
      return false;
    }
    const emMaos = await inventory.getStack(inventory.character(eu.characterId), baseId);
    if (emMaos < novo) {
      notify(actorId, `You have ${emMaos}, tried to offer ${novo}.`);
      return false;
    }
    eu.items.set(baseId, novo);
  }

  touch(session);
  descrever(session);
  return true;
}

/** Sends the current offer to both sides. For now, this constitutes the entire UI. */
function descrever(session) {
  const linha = (lado) => lado.items.size === 0
    ? '(nothing)'
    : [...lado.items.entries()].map(([b, q]) => `0x${b.toString(16)}x${q}`).join(', ');

  const a = linha(session.a);
  const b = linha(session.b);
  notify(session.a.actorId, `Trade v${session.version} — you: ${a} | them: ${b}`);
  notify(session.b.actorId, `Trade v${session.version} — you: ${b} | them: ${a}`);
}

/**
* Confirms the offer for **this version**. 
*
* Once both parties confirm the same version, the commit is triggered. 
*/
async function confirmTrade(actorId) {
  const session = sessionOf(actorId);
  if (!session || session.state !== STATES.ACTIVE) {
    notify(actorId, 'You are not in an open trade.');
    return false;
  }

  const { eu, outro } = sidesOf(session, actorId);
  if (eu.items.size === 0 && outro.items.size === 0) {
    notify(actorId, 'There is nothing to trade.');
    return false;
  }

  eu.confirmedVersion = session.version;
  session.touchedAt = now();

  if (outro.confirmedVersion !== session.version) {
    notify(actorId, 'Confirmed. Waiting for the other side.');
    notify(outro.actorId, 'The other side confirmed. /tradeconfirm to close the deal.');
    return true;
  }

  return commitTrade(session);
}

/**
* The finalization step. **Revalidates everything from scratch** and carries out both sides of the exchange within a single transaction. 
*
* What is revalidated, and why:
*
* | Revalidation | What might have happened between the initial confirmation and now | 
* |---|---| 
* | Both parties still logged in | One disconnected — `getActiveCharacterData` stops returning a response | 
* | Same character | One switched characters while using the same actor/account | 
* | Distance | One moved too far away | 
* | Status (handcuffed, imprisoned) | Guards arrived in the middle of the scene | 
* | Possession | Item was sold at a stall, dropped, or used in crafting | 
*
* The first four checks are handled by this function. The fifth is handled by the `FOR UPDATE` clause within the `exchange` process—which is the only place it can be handled, as the other checks cannot be locked. 
*/
async function commitTrade(session) {
  session.state = STATES.COMMITTING;

  const falhar = (motivo) => {
    finish(session, STATES.CANCELLED);
    notify(session.a.actorId, `Trade cancelled: ${motivo}`);
    notify(session.b.actorId, `Trade cancelled: ${motivo}`);
    return false;
  };

  for (const lado of [session.a, session.b]) {
    const vivo = commands.getActiveCharacterData(lado.actorId);
    if (!vivo || vivo.characterId !== lado.characterId) {
      return falhar('the other side left.');
    }
  }

  const alcance = rangeUtils.assertRange(session.a.actorId, session.b.actorId, TRADE_RANGE);
  if (!alcance.ok) return falhar(alcance.reason || 'you moved too far apart.');

  for (const lado of [session.a, session.b]) {
// `core/action-policy` acts as the authority on whether "this character can trade
// right now," and `trade` is already an action registered there—well before
// this file came into play. Calling the policy, rather than reading
// `character-state` directly, ensures that conditions like being handcuffed,
// imprisoned, downed, dead, or in a safe zone are all accounted for here—
// without this file needing to have any knowledge of those five states.
    const veredito = actionPolicy.canPerform(lado.characterId, 'trade', {
      actorId: lado.actorId,
      targetActorId: lado === session.a ? session.b.actorId : session.a.actorId
    });
    if (!veredito.allowed) return falhar(veredito.reason.toLowerCase());
  }

  const legs = [];
  if (session.a.items.size > 0) {
    legs.push({
      from: inventory.character(session.a.characterId, session.a.actorId),
      to: inventory.character(session.b.characterId, session.b.actorId),
      items: [...session.a.items.entries()].map(([baseId, quantity]) => ({ baseId, quantity }))
    });
  }
  if (session.b.items.size > 0) {
    legs.push({
      from: inventory.character(session.b.characterId, session.b.actorId),
      to: inventory.character(session.a.characterId, session.a.actorId),
      items: [...session.b.items.entries()].map(([baseId, quantity]) => ({ baseId, quantity }))
    });
  }

// The version is part of the key: a commit from v3 and one from v4 are distinct
// requests, and they should never be deduplicated against each other.
  const resultado = await inventory.exchange({
    legs,
    reason: 'trade',
    module: MODULE,
    requestId: `${session.id}.v${session.version}`
  });

  if (!resultado.ok) {
    return falhar(resultado.reason);
  }

  finish(session, STATES.COMPLETED);
  notify(session.a.actorId, 'Deal closed.');
  notify(session.b.actorId, 'Deal closed.');
  commands.broadcastProximityMessage(session.a.actorId, '* shakes hands, sealing the deal.', 500);
  console.log(`[trade] ${session.id} completed (transfer=${resultado.transferId})`);
  return true;
}

/** Either one can cancel, at any time before `COMMITTING`. */
function cancelTrade(actorId, motivo = 'The trade was cancelled.') {
  const session = sessionOf(actorId);
  if (!session) return false;
  if (session.state === STATES.COMMITTING) {
    notify(actorId, 'The trade is already being closed.');
    return false;
  }

  finish(session, STATES.CANCELLED);
  notify(session.a.actorId, motivo);
  notify(session.b.actorId, motivo);
  return true;
}

/**
* Disconnection. **The item was never in custody**, so there is nothing to
* return: offers exist only as intentions in memory, and the actual transfer
* of an item occurs only upon commit. This is why an offer is not "deposited"
* into a session—a custodial model would require a database table and a
* recovery mechanism for items trapped in a session that ceased to exist
* when the server went down. 
*
* Called by the module's `initialize()` method, via `commands.removeActiveCharacter`. 
*/
function onDisconnect(actorId) {
  const id = _byActor.get(actorId);
  if (!id) return;
  const session = _sessions.get(id);
  if (!session) {
    _byActor.delete(actorId);
    return;
  }
  if (session.state === STATES.COMMITTING) return; // let the commit finish
  finish(session, STATES.CANCELLED);
  const { outro } = sidesOf(session, actorId);
  notify(outro.actorId, 'The other side left. Trade cancelled.');
}

/** Shuts everything down. Called during the module's `shutdown`. */
function sweep() {
  for (const session of [..._sessions.values()]) {
    finish(session, STATES.EXPIRED);
  }
  _byActor.clear();
}

// ─────────────────────────────────────────────────────────────────────────────
// Surface
// ─────────────────────────────────────────────────────────────────────────────

/**
* Registers `trade.request` with the Interaction Framework.
*
* Only the invitation constitutes an interaction; the remainder of the trade
* takes place within a session that already includes both parties. Furthermore,
* a contextual menu for another player is not the appropriate place to
* "add an item to my offer." 
*/
function registerInteractions() {
  interactionRegistry.register({
    id: 'trade.request',
    module: MODULE,
    target: interactionRegistry.TARGET_TYPES.PLAYER,
    label: 'Propose a trade',
    section: 'social',
    order: 20,
    distance: TRADE_RANGE,
    policyAction: 'trade',
    audit: interactionRegistry.AUDIT_LEVELS.TRACE,
    idempotent: false,
// Some from the menu for those already engaged in a trade—on both sides. A button that
// simply responds "you are already in a trade" teaches the player to ignore the menu.
    canSee: async ctx => !sessionOf(ctx.actorId) && !sessionOf(ctx.target.actorId),
    execute: async ctx => {
      const ok = requestTrade(ctx.actorId, ctx.target.actorId);
      return { message: ok ? 'Invitation sent.' : 'Could not propose a trade.' };
    }
  });
}

/**
* Bridge to the CEF `trade-overlay` (`index.html`) — following the same format as
* `player-panel-service.js handleUiEvent`. Until 08/22/2026, the "Close" button
* on the overlay would call `mp.trigger('cef::trade:cancel', {})`, which had
* NO server-side listener (confirmed via grep) — accepting, confirming, or
* canceling relied entirely on typing `/tradeaccept`, `/tradeconfirm`, or
* `/tradecancel`, even though the on-screen UI suggested otherwise. See
* `docs/technical/PLAYER_ACTION_SHORTCUTS_PLAN.md`, Phase 1.
*
* The three functions (`acceptTrade`, `confirmTrade`, and `cancelTrade`) already
* exist and are the same ones invoked by the text commands; this does not
* duplicate logic, but rather provides an additional way to trigger it. 
* @param {number} actorId
* @param {{type?: string}} uiEvent
* @returns {Promise<boolean>|boolean}
*/
function handleUiEvent(actorId, uiEvent) {
  if (!uiEvent || typeof uiEvent.type !== 'string') return false;

  switch (uiEvent.type) {
    case 'trade:accept':
      return acceptTrade(actorId);
    case 'trade:confirm':
      return confirmTrade(actorId);
    case 'trade:cancel':
      return cancelTrade(actorId);
    default:
      return false;
  }
}

function commandDefs() {
  return [
    {
      name: '/trade',
      description: '[Trade] Propose a trade to someone',
      usage: '/trade <player#>',
      handler: (actorId, args) => {
        const alvo = Number.parseInt(String(args).trim().replace(/^0x/i, ''), 16);
        if (!Number.isSafeInteger(alvo)) return notify(actorId, 'Usage: /trade <player#>');
        requestTrade(actorId, alvo);
      }
    },
    {
      name: '/tradeaccept',
      description: '[Trade] Accept the pending invitation',
      usage: '/tradeaccept',
      handler: (actorId) => acceptTrade(actorId)
    },
    {
      name: '/tradeadd',
      description: '[Trade] Add an item to your offer (negative quantity removes)',
      usage: '/tradeadd <baseId> <quantity>',
      handler: (actorId, args) => {
        const [bruto, qtd] = String(args).trim().split(/\s+/);
        const baseId = Number.parseInt(String(bruto || '').replace(/^0x/i, ''), 16);
        const quantity = Number.parseInt(qtd, 10);
        if (!Number.isSafeInteger(baseId) || !Number.isSafeInteger(quantity)) {
          return notify(actorId, 'Usage: /tradeadd <baseId> <quantity>');
        }
        return addItem(actorId, baseId, quantity);
      }
    },
    {
      name: '/tradeconfirm',
      description: '[Trade] Confirm the current offer',
      usage: '/tradeconfirm',
      handler: (actorId) => confirmTrade(actorId)
    },
    {
      name: '/tradecancel',
      description: '[Trade] Cancel the trade',
      usage: '/tradecancel',
      handler: (actorId) => cancelTrade(actorId)
    }
  ];
}

module.exports = {
  STATES,
  SESSION_TTL_MS,
  INVITE_TTL_MS,
  TRADE_RANGE,
  MAX_ITEMS_PER_SIDE,

  requestTrade,
  acceptTrade,
  addItem,
  confirmTrade,
  cancelTrade,
  onDisconnect,
  sweep,

  registerInteractions,
  commandDefs,
  handleUiEvent,

// For testing purposes only: the session resides in memory, and the test needs to age it—without
// waiting three minutes—and inspect its state without going through the UI.
  _sessions,
  _sessionOf: sessionOf
};
