/**
* resource-node-service.js
*
* **The Resource Node Framework.** A resource node (such as an ore vein or a tree)
* featuring a capacity, on-demand regeneration, and a single write operation—`consume`—
* which decrements the node and grants the item in one atomic transaction. 
* Specific actions like mining, woodcutting, or hunting do not reside here; this is
* a generic engine invoked by a concrete profession (e.g., Miner, Lumberjack) only
* after checks for distance, required tools, and an active gathering session have
* already been performed—none of which are handled by this file. 
*
* ─── Why `consume` grants the item in the SAME transaction that decrements the node ─
*
* If these were two separate transactions (decrementing the node, followed by
* `transactionService.giveItem`), a failure occurring between them would leave
* the node depleted while the player receives nothing—the resource would be
* destroyed without being granted to anyone. `core/transaction-service.js`
* addresses this exact issue for cases requiring multiple effects to be committed
* together; it exports `tx.*` primitives, which participate in the **caller's**
* transaction rather than initiating a new one. This follows the same pattern
* used by `crafting-service.js` to consume ingredients and provide a result
* in a single atomic operation. 
*
* ─── Concurrency: why locking by `id` is sufficient ──────────────────────────
*
* Unlike `profession-service.grantProfession` (which must lock ALL active rows
* associated with a character to enforce a limit), `consume` only requires a lock
* on the specific node row: `SELECT ... WHERE id = ? FOR UPDATE`. This serializes
* access when two players compete for the same resource node—the second player
* reads the capacity as already decremented by the first, rather than reading
* an obsolete value. This concerns §25 of the
* professions briefing ("neither capacity = -1 nor duplication"), handled by the
* same mechanism that `core/transaction-service._applyGoldDelta` already uses for
* gold. 
*/

'use strict';

const database = require('./database');
const transactionService = require('./core/transaction-service');
const professionService = require('./profession-service');
const { isValidType } = require('./core/resource-node-registry');

// ─────────────────────────────────────────────────────────────────────────────
// FormDesc Format
// ─────────────────────────────────────────────────────────────────────────────

/**
* Hex value WITHOUT the `0x` prefix, followed by a colon and the filename —
* this follows the project's `CLAUDE.md` convention (e.g., "cell and base are '162e2:Skyrim.esm'"). 
* It is validated here for the same reason it is documented: using `0x162e2`
* does not trigger any errors within Papyrus, but it simply fails to work in-game. 
*/
const FORM_DESC_SHAPE = /^[0-9a-f]{1,8}:[^:]+\.(esm|esp|esl)$/i;

function isValidFormDesc(v) {
  return typeof v === 'string' && FORM_DESC_SHAPE.test(v);
}

// ─────────────────────────────────────────────────────────────────────────────
// Auxiliares
// ─────────────────────────────────────────────────────────────────────────────

function _deps(dependencies = {}) {
  return {
    db: dependencies.db || database,
    transactionService: dependencies.transactionService || transactionService,
    professionService: dependencies.professionService || professionService
  };
}

function _isPositiveInt(v) {
  return Number.isSafeInteger(v) && v > 0;
}
/**
* Current capacity, calculated—never stored here. `elapsedMs` since
* `last_updated_at` is converted into units based on `regen_per_hour` and
* rounded down (regenerating 0.9 of a unit counts as regenerating nothing);
* this is then added to the stored capacity, capped at `max_capacity`. 
*
* @param {{current_capacity:number, max_capacity:number, regen_per_hour:number, last_updated_at:Date|string}} row
* @param {number} nowMs
*/
function _computeCapacity(row, nowMs) {
  const gravada = Number(row.current_capacity);
  if (gravada >= row.max_capacity) return row.max_capacity;
  const atualizadoEm = new Date(row.last_updated_at).getTime();
  const elapsedMs = Math.max(0, nowMs - atualizadoEm);
  const regenerado = Math.floor((elapsedMs / 3_600_000) * row.regen_per_hour);
  return Math.min(row.max_capacity, gravada + regenerado);
}

function _rowToState(row, nowMs) {
  if (!row) return null;
  const capacity = _computeCapacity(row, nowMs);
  return {
    id: row.id,
    formDesc: row.form_desc,
    type: row.type,
    resourceBaseId: row.resource_base_id,
    yieldPerAction: row.yield_per_action,
    capacity,
    maxCapacity: row.max_capacity,
    regenPerHour: row.regen_per_hour,
    requiredProfession: row.required_profession,
    requiredRank: row.required_rank,
    enabled: !!row.enabled,
    state: capacity > 0 ? 'available' : 'depleted'
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Creation / administration
// ─────────────────────────────────────────────────────────────────────────────

/**
* Registers a new node. It does not undergo capability or admin-action checks at this stage —
* there is currently no tool in place for positioning nodes (this is a task for a
* future phase, when the Miner role truly requires it); until then, this is
* invoked via a seed script—subject to review—much like how `crafting_recipes`
* is seeded by `seed-forging.sql`. 
*
* @param {object} opts
* @param {string} opts.formDesc
* @param {string} opts.type one of core/resource-node-registry.NODE_TYPES
* @param {number} opts.resourceBaseId
* @param {number} opts.maxCapacity
* @param {number} [opts.yieldPerAction] defaults to 1
* @param {number} [opts.regenPerHour] defaults to 0
* @param {string|null} [opts.requiredProfession]
* @param {number|null} [opts.requiredRank]
* @param {object} [dependencies]
*/
async function createNode(opts, dependencies = {}) {
  const deps = _deps(dependencies);
  const {
    formDesc, type, resourceBaseId, maxCapacity,
    yieldPerAction = 1, regenPerHour = 0,
    requiredProfession = null, requiredRank = null
  } = opts || {};

  if (!isValidFormDesc(formDesc)) return { ok: false, code: 'invalid_form_desc' };
  if (!isValidType(type)) return { ok: false, code: 'invalid_type' };
  if (!_isPositiveInt(resourceBaseId)) return { ok: false, code: 'invalid_resource_base_id' };
  if (!_isPositiveInt(maxCapacity)) return { ok: false, code: 'invalid_max_capacity' };
  if (!Number.isSafeInteger(yieldPerAction) || yieldPerAction <= 0) return { ok: false, code: 'invalid_yield' };
  if (!Number.isSafeInteger(regenPerHour) || regenPerHour < 0) return { ok: false, code: 'invalid_regen' };
  if (requiredRank !== null && (!Number.isInteger(requiredRank) || requiredRank < 0)) {
    return { ok: false, code: 'invalid_required_rank' };
  }

  const existing = await deps.db.query('SELECT id FROM resource_nodes WHERE form_desc = ?', [formDesc]);
  if (existing.length > 0) return { ok: false, code: 'form_desc_taken' };

  const result = await deps.db.query(
    `INSERT INTO resource_nodes
      (form_desc, type, resource_base_id, yield_per_action, max_capacity, current_capacity,
       regen_per_hour, required_profession, required_rank)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [formDesc, type, resourceBaseId, yieldPerAction, maxCapacity, maxCapacity, regenPerHour, requiredProfession, requiredRank]
  );

  return { ok: true, data: { id: result.insertId } };
}

/** @param {string} formDesc @param {boolean} enabled @param {object} [dependencies] */
async function setNodeEnabled(formDesc, enabled, dependencies = {}) {
  const deps = _deps(dependencies);
  const result = await deps.db.query('UPDATE resource_nodes SET enabled = ? WHERE form_desc = ?', [enabled ? 1 : 0, formDesc]);
  return { ok: result.affectedRows > 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Query
// ─────────────────────────────────────────────────────────────────────────────

/**
* Current state of the node, with capacity ALREADY recalculated — read-only;
* performs no write operations. @param {string} formDesc @param {object} [dependencies]
*/
async function getNode(formDesc, dependencies = {}) {
  const deps = _deps(dependencies);
  const rows = await deps.db.query('SELECT * FROM resource_nodes WHERE form_desc = ?', [formDesc]);
  return rows.length > 0 ? _rowToState(rows[0], Date.now()) : null;
}

/** Minimal list for physical discovery via prompt; does not expose a reward. */
async function listEnabledNodes(dependencies = {}) {
  const deps = _deps(dependencies);
  const rows = await deps.db.query(
    'SELECT form_desc FROM resource_nodes WHERE enabled = 1 ORDER BY id'
  );
  return rows
    .map((row) => row.form_desc)
    .filter(isValidFormDesc);
}

// ─────────────────────────────────────────────────────────────────────────────
// Consumption
// ─────────────────────────────────────────────────────────────────────────────

/**
* Consumes a collection from a node and delivers the item, atomically. 
*
* Returns a typed result, following the same convention as `profession-service.js`:
* `{ok:true, data}` for success, `{ok:false, code}` for expected rejections
* (node ​​depleted, disabled, or profession/rank gate restrictions), and throws
* an error in the event of infrastructure failure. 
*
* @param {object} opts
* @param {number} opts.characterId
* @param {number} [opts.actorId] Required only for client-side reflection (see
*   `transactionService.tx.applyToClient`); if omitted, the item is still
*   correctly recorded in the database and will be reconciled upon the next
*   login—the same behavior as `transaction-service.giveItem`. 
* @param {string} opts.formDesc
* @param {string} opts.requestId An opaque identifier for the attempt.
* @param {number} [opts.cooldownMs] An authoritative interval per character/node.
* @param {object} [dependencies]
*/
async function consume(opts, dependencies = {}) {
  const deps = _deps(dependencies);
  const { characterId, actorId = null, formDesc, requestId, cooldownMs = 0 } = opts || {};

  if (!_isPositiveInt(characterId)) return { ok: false, code: 'invalid_character' };
  if (!isValidFormDesc(formDesc)) return { ok: false, code: 'invalid_form_desc' };
  if (typeof requestId !== 'string' || requestId.length < 8 || requestId.length > 48) {
    return { ok: false, code: 'invalid_request_id' };
  }
  if (!Number.isSafeInteger(cooldownMs) || cooldownMs < 0 || cooldownMs > 3_600_000) {
    return { ok: false, code: 'invalid_cooldown' };
  }

  const conn = await deps.db.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query('SELECT * FROM resource_nodes WHERE form_desc = ? FOR UPDATE', [formDesc]);
    const row = rows[0] || null;
    if (!row) {
      await conn.rollback();
      return { ok: false, code: 'not_found' };
    }
    if (!row.enabled) {
      await conn.rollback();
      return { ok: false, code: 'node_disabled' };
    }

    const idempotencyKey = `resource-node:${characterId}:${requestId}`;
    const [replays] = await conn.query(
      'SELECT transaction_id FROM inventory_transactions WHERE idempotency_key = ? LIMIT 1',
      [idempotencyKey]
    );
    if (replays.length > 0) {
      await conn.rollback();
      return { ok: true, replay: true, data: { formDesc } };
    }

    if (cooldownMs > 0) {
      const [gathers] = await conn.query(
        `SELECT last_gathered_at FROM resource_node_gathers
         WHERE resource_node_id = ? AND character_id = ? FOR UPDATE`,
        [row.id, characterId]
      );
      if (gathers.length > 0) {
        const elapsedMs = Date.now() - new Date(gathers[0].last_gathered_at).getTime();
        if (elapsedMs < cooldownMs) {
          await conn.rollback();
          return { ok: false, code: 'cooldown', data: { retryAfterMs: cooldownMs - Math.max(0, elapsedMs) } };
        }
      }
    }

    if (row.required_profession) {
      const tem = await deps.professionService.hasProfession(characterId, row.required_profession, { db: deps.db });
      if (!tem) {
        await conn.rollback();
        return { ok: false, code: 'profession_required', data: { required: row.required_profession } };
      }
      if (row.required_rank !== null) {
        const estado = await deps.professionService.getProfessionState(characterId, row.required_profession, { db: deps.db });
        if (!estado || estado.rank < row.required_rank) {
          await conn.rollback();
          return { ok: false, code: 'rank_too_low', data: { required: row.required_rank, current: estado ? estado.rank : 0 } };
        }
      }
    }

    const nowMs = Date.now();
    const capacidadeAtual = _computeCapacity(row, nowMs);
    if (capacidadeAtual < row.yield_per_action) {
// We also save the recalculated capacity — without this, an idle node (one
// with no active harvesting attempts) would never update `last_updated_at`,
// and any subsequent attempt would trigger a recalculation starting from
// an increasingly distant point in time. While this is mathematically
// harmless (as the calculation is always performed "from the last recorded
// value" rather than "from the beginning of time"), saving it here ensures
// that the data stored on disk remains accurate for anyone querying
// `getNode` directly from the database.
      await conn.query(
        'UPDATE resource_nodes SET current_capacity = ?, last_updated_at = ? WHERE id = ?',
        [capacidadeAtual, new Date(nowMs), row.id]
      );
      await conn.commit();
      return { ok: false, code: 'depleted', data: { capacity: capacidadeAtual } };
    }

    const novaCapacidade = capacidadeAtual - row.yield_per_action;
    await conn.query(
      'UPDATE resource_nodes SET current_capacity = ?, last_updated_at = ? WHERE id = ?',
      [novaCapacidade, new Date(nowMs), row.id]
    );

    // Mesma transação: o recurso só sai do nó se o item entrar no inventário.
    await deps.transactionService.tx.applyInventoryDelta(conn, characterId, row.resource_base_id, row.yield_per_action);
    await deps.transactionService.tx.recordInventoryLedger(conn, {
      characterId,
      baseId: row.resource_base_id,
      delta: row.yield_per_action,
      reason: `resource_node:${formDesc}`,
      module: 'resource-node',
      idempotencyKey
    });

    if (cooldownMs > 0) {
      await conn.query(
        `INSERT INTO resource_node_gathers (resource_node_id, character_id, last_gathered_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE last_gathered_at = VALUES(last_gathered_at)`,
        [row.id, characterId, new Date(nowMs)]
      );
    }

    await conn.commit();

// After the commit, similar to `transaction-service.giveItem` — the database is the
// source of truth; the client is reconciled if this fails.
    deps.transactionService.tx.applyToClient(actorId, row.resource_base_id, row.yield_per_action);

    return {
      ok: true,
      data: {
        formDesc,
        resourceBaseId: row.resource_base_id,
        yield: row.yield_per_action,
        capacity: novaCapacidade,
        maxCapacity: row.max_capacity
      }
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = {
  isValidFormDesc,
  createNode,
  setNodeEnabled,
  getNode,
  listEnabledNodes,
  consume,
// Exposed for testing purposes only.
  _computeCapacity,
  _rowToState
};
