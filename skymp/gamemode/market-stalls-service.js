/**
 * market-stalls-service.js
 *
 * Barraquinhas de venda controladas pelo servidor.
 *
 * Fluxo:
 * - Dono monta uma barraca na posicao atual.
 * - Dono lista itens; o servidor remove do inventario persistente e move para o estoque da barraca.
 * - Comprador paga; o servidor calcula imposto, paga vendedor/cidade e entrega item.
 * - Guarda/fiscal pode inspecionar, suspender e confiscar via permissoes de governanca.
 *
 * Decisoes de design:
 * - Itens confiscados sao destruidos permanentemente (RP: contrabando e apreendido e destruido).
 *   Isso evita abuso por guardas transferindo itens para si. O log completo fica em market_stall_audit.
 * - Rate limiting em memoria previne spam de comandos (2s cooldown por jogador por acao).
 * - Auditoria dedicada em market_stall_audit (com stall_id) em vez de audit_logs generico.
 */

const db = require('./database');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const commands = require('./commands');
const inventory = require('./inventory-service');
const actionPolicy = require('./core/action-policy');
const admin = require('./admin-service');
const governance = require('./governance-service');
const transactionService = require('./core/transaction-service');
const economyService = require('./core/economy-service');
const interactionRegistry = require('./core/interaction-registry');
const { actorRef, baseRef } = require('./core/papyrus');

const MODULE = 'market_stalls';

/**
 * Alcance para interagir com uma barraca, em unidades do Skyrim.
 *
 * O mesmo de `chat.localRange` (fala normal): quem consegue conversar com o
 * vendedor consegue comprar dele. Vem de `core/proximity-ranges.js` porque
 * inventar um quarto número aqui repetiria o bug que aquele arquivo existe
 * para ter consertado — três tabelas de raio que discordavam entre si.
 *
 * O menu antigo não checava distância nenhuma na montagem: a vitrine de uma
 * barraca aparecia para quem estivesse na mesma célula, a qualquer distância.
 */
const STALL_INTERACTION_RANGE = require('./core/proximity-ranges').RANGES.say;
const MAX_STALLS_PER_CHARACTER = 2;
const MIN_STALL_DISTANCE = 250;
const DEFAULT_TAX_RATE = 0.05;
const MAX_PRICE = 1_000_000;
const RATE_LIMIT_MS = 2000;

// Mensagens que o jogador PODE ver, porque descrevem uma regra do jogo e não
// uma falha interna. Tudo o que não casa aqui vira uma frase genérica e o
// detalhe fica no log — antes, um erro de SQL ia inteiro pra tela de quem
// clicou em comprar, com nome de tabela e coluna junto.
const ERROS_DE_REGRA = /not available|your own stall|Not enough gold|Insufficient stock/i;
const VISUAL_CONFIG_PATH = path.resolve(__dirname, '../config/market-stalls.visual.json');

const PERMISSIONS = Object.freeze({
  STALL_INSPECT: 'stall_inspect',
  STALL_SUSPEND: 'stall_suspend',
  STALL_CONFISCATE: 'stall_confiscate',
  STALL_ISSUE_LICENSE: 'stall_issue_license',
  STALL_COLLECT_TAX: 'stall_collect_tax'
});

let initialized = false;
let visualConfig = {
  enabled: false,
  defaultStallBaseId: null,
  fallbackDisplayName: 'Barraca de Comerciante',
  scale: 1.0
};

// ─────────────────────────────────────────────────────────────────────────────
// Rate limiting em memoria: characterId:action → timestamp do ultimo uso
// ─────────────────────────────────────────────────────────────────────────────
const _rateLimits = new Map();

/**
 * Verifica rate limit para um personagem + acao.
 * @param {number} characterId
 * @param {string} action
 * @returns {boolean} true se BLOQUEADO (rate limited)
 */
function isRateLimited(characterId, action, requestId = null) {
  const key = `${characterId}:${action}`;
  const now = Date.now();
  const last = _rateLimits.get(key);
  if (last && now - last.timestamp < RATE_LIMIT_MS && (!requestId || last.requestId !== requestId)) {
    return true;
  }
  _rateLimits.set(key, { timestamp: now, requestId });
  return false;
}

/**
 * Limpa rate limits antigos (chamado periodicamente para evitar memory leak).
 */
function _cleanupRateLimits() {
  const cutoff = Date.now() - RATE_LIMIT_MS * 2;
  for (const [key, entry] of _rateLimits.entries()) {
    if (entry.timestamp < cutoff) _rateLimits.delete(key);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function normalizePurchaseRequestId(value) {
  if (value === undefined || value === null) return uuid();
  if (typeof value !== 'string') return null;
  const key = value.trim();
  return key.length >= 8 && key.length <= 64 ? key : null;
}

async function findPurchaseReplay(conn, idempotencyKey) {
  const [rows] = await conn.query(
    `SELECT id, stall_id, buyer_character_id, count, unit_price, tax_amount
     FROM market_stall_sales WHERE idempotency_key = ? FOR UPDATE`,
    [idempotencyKey]
  );
  return rows[0] || null;
}

function notify(actorId, message) {
  commands.sendNotification(actorId, message);
}

function getCharacter(actorId) {
  return commands.getActiveCharacterData(actorId);
}

function parseActorId(raw) {
  if (!raw) return NaN;
  const value = String(raw);
  return Number.parseInt(value.toLowerCase().startsWith('0x') ? value.slice(2) : value, 16);
}

function parseFormId(raw) {
  if (!raw) return NaN;
  const value = String(raw);
  return Number.parseInt(value.toLowerCase().startsWith('0x') ? value.slice(2) : value, 16);
}

function loadVisualConfig() {
  if (!fs.existsSync(VISUAL_CONFIG_PATH)) {
    return visualConfig;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(VISUAL_CONFIG_PATH, 'utf8'));
    visualConfig = {
      ...visualConfig,
      ...parsed
    };
  } catch (err) {
    console.error('[market-stalls] Failed to load visual config:', err.message);
  }
  return visualConfig;
}

function parseConfiguredFormId(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  const raw = String(value);
  return Number.parseInt(raw.toLowerCase().startsWith('0x') ? raw.slice(2) : raw, raw.toLowerCase().startsWith('0x') ? 16 : 10);
}

function parsePositiveInt(raw, fallback = 0) {
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function getLoc(actorId) {
  if (typeof mp === 'undefined') {
    return { pos: [0, 0, 0], cellId: 'test-cell', angleZ: 0 };
  }
  const loc = mp.get(actorId, 'locationalData') || {};
  const pos = loc.pos || [0, 0, 0];
  return {
    pos,
    cellId: loc.cellOrWorldDesc || loc.cellOrWorldSpaceId || loc.cellId || loc.worldOrCell || loc.worldOrCellDesc || 'unknown',
    angleZ: loc.rot?.[2] || loc.angleZ || 0
  };
}

function distance(a, b) {
  const dx = a.pos_x - b.pos_x;
  const dy = a.pos_y - b.pos_y;
  const dz = a.pos_z - b.pos_z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function addItemToClient(actorId, baseId, count) {
  if (typeof mp === 'undefined') return;
  try {
    mp.callPapyrusFunction('method', 'ObjectReference', 'AddItem', actorRef(actorId), [baseRef(baseId), count, true]);
  } catch (err) {
    console.error(`[market-stalls] Failed to sync purchased item 0x${baseId.toString(16)}:`, err.message);
  }
}

async function spawnStallVisual(actorId, loc, name) {
  if (!visualConfig.enabled || typeof mp === 'undefined') {
    return null;
  }

  const baseId = parseConfiguredFormId(visualConfig.defaultStallBaseId);
  if (!Number.isFinite(baseId) || baseId <= 0) {
    console.warn('[market-stalls] Visual spawn enabled but defaultStallBaseId is not configured.');
    return null;
  }

  try {
    let refId = null;
    if (typeof mp.callPapyrusFunction === 'function') {
      const formToPlace = mp.callPapyrusFunction('global', 'Game', 'getFormEx', null, [baseId]);
      // O fallback anterior era `: actorId` — o FormID cru, que e exatamente a
      // forma que o achado 2.13 do QA_REPORT identificou como invalida. Cair
      // nela quando `getDescFromId` some e pior do que nao colocar a barraca:
      // a chamada nao lanca, o `placed` volta vazio, e o codigo abaixo so
      // registra "PlaceAtMe returned no reference" — um erro de contrato
      // disfarcado de falha de asset. Sem `getDescFromId` nao ha `self`
      // valido possivel, entao a saida honesta e desistir do visual.
      if (typeof mp.getDescFromId !== 'function') {
        console.warn('[market-stalls] Visual spawn indisponivel: mp.getDescFromId ausente, sem self valido pro Papyrus.');
        return null;
      }
      const placed = mp.callPapyrusFunction(
        'method',
        'ObjectReference',
        'PlaceAtMe',
        actorRef(actorId),
        [formToPlace, 1, true, false]
      );
      refId = placed?.desc && typeof mp.getIdFromDesc === 'function'
        ? mp.getIdFromDesc(placed.desc)
        : placed;
    } else if (typeof mp.place === 'function') {
      refId = mp.place(baseId);
    }

    if (!refId) {
      console.warn('[market-stalls] Visual spawn failed: PlaceAtMe returned no reference.');
      return null;
    }

    mp.set(refId, 'pos', loc.pos);
    mp.set(refId, 'worldOrCellDesc', loc.cellId);
    mp.set(refId, 'angle', [0, 0, loc.angleZ || 0]);
    if (visualConfig.scale && visualConfig.scale !== 1) {
      mp.set(refId, 'scale', visualConfig.scale);
    }
    if (name && typeof mp.set === 'function') {
      mp.set(refId, 'displayName', name || visualConfig.fallbackDisplayName);
    }
    return refId;
  } catch (err) {
    console.error('[market-stalls] Failed to spawn stall visual:', err.message);
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Audit — usa tabela dedicada market_stall_audit (com stall_id)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Registra acao na tabela market_stall_audit.
 * Usa tabela dedicada em vez de audit_logs generico para permitir queries
 * por stall_id e manter o historico de barracas separado.
 *
 * @param {number|null} actorActorId - actorId do ator que executou a acao
 * @param {string} action - tipo da acao (ex: 'stall:place', 'stall:buy')
 * @param {string|null} details - detalhes em texto livre
 * @param {number|null} stallId - ID da barraca (quando aplicavel)
 */
async function audit(actorActorId, action, details, stallId = null) {
  const actor = getCharacter(actorActorId);
  try {
    await db.query(
      `INSERT INTO market_stall_audit (stall_id, actor_character_id, action, details)
       VALUES (?, ?, ?, ?)`,
      [stallId, actor?.characterId || null, `${MODULE}:${action}`, details || null]
    );
  } catch (err) {
    // Fallback para audit_logs generico se market_stall_audit falhar
    console.error('[market-stalls] Failed to write market_stall_audit, falling back:', err.message);
    admin.auditLog(actor?.accountId || null, null, `${MODULE}:${action}`, details || null);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Permissoes e lookup de cidade
// ─────────────────────────────────────────────────────────────────────────────

async function hasStallPermission(actorId, permission, cityId = null) {
  if (admin.hasPermission(actorId, 'manage_staff')) return true;
  const context = cityId ? { scopeType: governance.SCOPE.CITY, scopeId: cityId } : {};
  const result = await governance.hasPermission(actorId, permission, context);
  return result.allowed;
}

async function getNearestCityId(loc) {
  if (!loc) {
    const rows = await db.query('SELECT id FROM cities ORDER BY id LIMIT 1');
    return rows[0]?.id || null;
  }
  const cities = await db.query(
    'SELECT id, pos_x, pos_y, pos_z, cell_id FROM cities WHERE pos_x IS NOT NULL'
  );
  if (cities.length === 0) {
    const fallback = await db.query('SELECT id FROM cities ORDER BY id LIMIT 1');
    return fallback[0]?.id || null;
  }
  // Priorizar mesma cell; senao, menor distancia euclidiana
  let best = null;
  let bestDist = Infinity;
  for (const city of cities) {
    const sameCellBonus = (city.cell_id && city.cell_id === loc.cellId) ? 0 : 50000;
    const d = Math.sqrt(
      Math.pow((city.pos_x || 0) - loc.pos[0], 2) +
      Math.pow((city.pos_y || 0) - loc.pos[1], 2) +
      Math.pow((city.pos_z || 0) - loc.pos[2], 2)
    ) + sameCellBonus;
    if (d < bestDist) {
      bestDist = d;
      best = city.id;
    }
  }
  return best;
}

async function getCityTaxRate(cityId) {
  if (!cityId) return DEFAULT_TAX_RATE;
  const rows = await db.query('SELECT tax_rate FROM cities WHERE id = ?', [cityId]);
  if (rows.length === 0) return DEFAULT_TAX_RATE;
  const rate = Number(rows[0].tax_rate);
  return Number.isFinite(rate) ? Math.max(0, Math.min(rate, 0.35)) : DEFAULT_TAX_RATE;
}

async function hasActiveLicense(characterId, cityId) {
  if (!cityId) return true;
  const rows = await db.query(
    `SELECT id FROM market_stall_licenses
     WHERE character_id = ?
       AND city_id = ?
       AND status = 'active'
       AND (expires_at IS NULL OR expires_at > NOW())
     LIMIT 1`,
    [characterId, cityId]
  );
  return rows[0] || null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Validacao e colocacao de barraca (com transacao e FOR UPDATE)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Valida e coloca barraca dentro de uma transacao para prevenir race conditions.
 * A contagem de barracas ativas usa FOR UPDATE para evitar que dois requests
 * simultaneos passem ambos na validacao.
 */
async function placeStall(actorId, name) {
  const character = getCharacter(actorId);
  if (!character) return;

  if (isRateLimited(character.characterId, 'stall_place')) {
    notify(actorId, 'Wait a moment before using this command again.');
    return;
  }

  const title = String(name || '').trim().slice(0, 96);
  if (!title) {
    notify(actorId, 'Usage: /stallplace <name>');
    return;
  }

  const action = actionPolicy.canPerform(character.characterId, 'stall_place');
  if (!action.allowed) {
    notify(actorId, action.reason || 'You cannot do that now.');
    return;
  }

  const loc = getLoc(actorId);
  const cityId = await getNearestCityId(loc);
  const taxRate = await getCityTaxRate(cityId);

  // Transacao para prevenir race condition na contagem de barracas e distancia
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // FOR UPDATE na contagem para serializar requests do mesmo jogador
    const [active] = await conn.query(
      `SELECT COUNT(*) AS total FROM market_stalls
       WHERE owner_character_id = ? AND status = 'active'
       FOR UPDATE`,
      [character.characterId]
    );
    if ((active[0]?.total || 0) >= MAX_STALLS_PER_CHARACTER) {
      throw new Error('You already have as many active stalls as allowed.');
    }

    const license = await hasActiveLicense(character.characterId, cityId);
    if (cityId && !license) {
      throw new Error('You need an active license in this city to set up a stall.');
    }

    // Verifica distancia de barracas na mesma cell
    const [nearby] = await conn.query(
      `SELECT id, pos_x, pos_y, pos_z FROM market_stalls
       WHERE status = 'active' AND cell_id = ?
       FOR UPDATE`,
      [loc.cellId]
    );
    for (const stall of nearby) {
      if (distance(stall, { pos_x: loc.pos[0], pos_y: loc.pos[1], pos_z: loc.pos[2] }) < MIN_STALL_DISTANCE) {
        throw new Error('Another stall is too close to this spot.');
      }
    }

    const visualRefId = await spawnStallVisual(actorId, loc, title);
    const [result] = await conn.query(
      `INSERT INTO market_stalls
        (owner_character_id, city_id, name, status, pos_x, pos_y, pos_z, cell_id, heading, visual_ref_id, tax_rate)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
      [character.characterId, cityId, title, loc.pos[0], loc.pos[1], loc.pos[2], loc.cellId, loc.angleZ, visualRefId, taxRate]
    );

    await conn.commit();
    await audit(actorId, 'stall:place', `stallId=${result.insertId} city=${cityId} name=${title}`, result.insertId);
    notify(actorId, `Stall set up: ${title} (#${result.insertId}).`);
  } catch (err) {
    await conn.rollback();
    notify(actorId, err.message);
  } finally {
    conn.release();
  }
}

async function packStall(actorId, stallIdRaw) {
  const character = getCharacter(actorId);
  if (!character) return;

  if (isRateLimited(character.characterId, 'stall_pack')) {
    notify(actorId, 'Wait a moment before using this command again.');
    return;
  }

  const stallId = parsePositiveInt(stallIdRaw, 0);

  // Trava a barraca e todos os itens listados numa unica transacao ANTES de
  // marcar qualquer coisa como removida — sem isso, packStall rodando junto
  // de removeItem/buyItem no mesmo item podia ler status='listed' duas vezes
  // e devolver/vender o mesmo item mais de uma vez (duplicacao de item).
  const conn = await db.getConnection();
  let stall = null;
  let items = [];
  try {
    await conn.beginTransaction();

    const [stallRows] = await conn.query('SELECT * FROM market_stalls WHERE id = ? AND status = ? FOR UPDATE', [stallId, 'active']);
    stall = stallRows[0];
    if (!stall) {
      await conn.rollback();
      notify(actorId, 'No such active stall.');
      return;
    }
    if (stall.owner_character_id !== character.characterId && !admin.hasPermission(actorId, 'manage_staff')) {
      await conn.rollback();
      notify(actorId, 'Only the owner can pack up this stall.');
      return;
    }

    const [itemRows] = await conn.query(
      `SELECT id, base_id, count FROM market_stall_items
       WHERE stall_id = ? AND status = 'listed' AND count > 0
       FOR UPDATE`,
      [stallId]
    );
    items = itemRows;

    // ── A devolucao acontece AQUI DENTRO ────────────────────────────────────
    //
    // Ela ficava depois do commit, num laco de `inventory.giveItem()` — N
    // transacoes independentes com os N itens ja marcados `removed`. Uma
    // barraca de dez itens com falha no quinto devolvia quatro e perdia seis,
    // sem caminho automatico de volta (auditoria §4.2).
    //
    // O comentario que estava aqui explicava corretamente por que a devolucao
    // vinha depois do commit — evitar que outra chamada reivindicasse o mesmo
    // item — e nao percebia que trocava uma janela de duplicacao por uma janela
    // de perda. Dentro da mesma transacao nao existe nenhuma das duas: os itens
    // ja estao travados por `FOR UPDATE` desde o SELECT acima.
    const chavePack = `stall.pack.${stallId}.${crypto.randomUUID().slice(0, 18)}`;
    let indice = 0;
    for (const item of items) {
      await conn.query('UPDATE market_stall_items SET status = ? WHERE id = ?', ['removed', item.id]);

      await transactionService.tx.applyInventoryDelta(conn, stall.owner_character_id, item.base_id, item.count);
      await transactionService.tx.recordInventoryLedger(conn, {
        characterId: stall.owner_character_id,
        ownerType: 'character', ownerRef: String(stall.owner_character_id),
        counterpartyType: 'market', counterpartyRef: String(stallId),
        baseId: item.base_id, delta: item.count,
        reason: 'stall_pack_return', module: MODULE,
        idempotencyKey: `${chavePack}#${indice++}`
      });
    }
    await conn.query('UPDATE market_stalls SET status = ?, updated_at = NOW() WHERE id = ?', ['packed', stallId]);

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    console.error('[market-stalls] packStall transaction failed:', err.message);
    notify(actorId, 'The stall could not be packed up.');
    return;
  } finally {
    conn.release();
  }

  // Cliente APOS o commit. O dono pode ser outro ator que nao quem recolheu
  // (staff com `manage_staff` recolhe barraca alheia), e pode estar offline —
  // por isso a projecao so acontece quando o dono e quem esta na frente.
  if (stall.owner_character_id === character.characterId) {
    for (const item of items) {
      transactionService.tx.applyToClient(actorId, item.base_id, item.count);
    }
  }

  if (typeof mp !== 'undefined' && stall.visual_ref_id) {
    try {
      mp.set(stall.visual_ref_id, 'isDisabled', true);
    } catch (err) {
      console.error('[market-stalls] Failed to disable stall visual:', err.message);
    }
  }
  await audit(actorId, 'stall:pack', `stallId=${stallId}`, stallId);
  notify(actorId, 'Stall packed up; the goods went back to the owner.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Gerenciamento de itens (com transacao para addItem)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lista item na barraca. Usa transacao para garantir que a barraca esta ativa
 * e pertence ao jogador no momento da insercao (previne race condition).
 */
async function addItem(actorId, stallIdRaw, baseIdRaw, countRaw, priceRaw, labelParts) {
  const character = getCharacter(actorId);
  if (!character) return;

  if (isRateLimited(character.characterId, 'stall_add')) {
    notify(actorId, 'Wait a moment before using this command again.');
    return;
  }

  const manageAction = actionPolicy.canPerform(character.characterId, 'stall_manage');
  if (!manageAction.allowed) {
    notify(actorId, manageAction.reason || 'You cannot do that now.');
    return;
  }

  const stallId = parsePositiveInt(stallIdRaw, 0);
  const baseId = parseFormId(baseIdRaw);
  const count = parsePositiveInt(countRaw, 0);
  const price = parsePositiveInt(priceRaw, 0);
  const label = String(labelParts || '').trim().slice(0, 96) || null;

  if (!stallId || !Number.isFinite(baseId) || count <= 0 || price <= 0) {
    notify(actorId, 'Usage: /stalladd <stallId> <baseId> <count> <price> <label>');
    return;
  }
  if (price > MAX_PRICE) {
    notify(actorId, `Highest price allowed: ${MAX_PRICE}g.`);
    return;
  }

  // Mesmo motivo do /additem: o baseId vem digitado em hexadecimal pelo
  // jogador. Aqui o custo de aceitar errado e maior — o item sai do inventario
  // dele, entra no estoque da barraca, e alguem paga por uma linha de banco que
  // nunca vira item na tela. Sem esta checagem o erro so apareceria como
  // reclamacao de compra, muito depois, sem nada no log ligando as duas coisas.
  const vereditoDoItem = require('./core/espm').pareceItem(baseId);
  if (!vereditoDoItem.ok) {
    notify(actorId, `Invalid item: ${vereditoDoItem.motivo}.`);
    return;
  }

  // ── Uma transacao: o item sai do inventario E vira anuncio, ou nada ──────
  //
  // Ate 13/08/2026 isto eram tres transacoes: `inventory.removeItem()` (que
  // commita a propria), depois o INSERT do anuncio na transacao de baixo, e um
  // `giveItem()` compensatorio no `catch`. Compensacao so cobre falha que ESTE
  // processo chega a observar: se o servidor morresse entre o commit da
  // primeira e o da segunda, o item saia do inventario e nunca virava anuncio,
  // e nada ligava a linha do razao a ausencia do anuncio.
  //
  // Ver docs/research/INVENTORY_TRADE_CRAFTING_AUDIT.md §4.1. A `buyItem`
  // deste mesmo arquivo ja fazia certo — a diferenca entre as duas era a
  // medida da divida.
  //
  // A barraca nao usa `core/inventory.transfer` porque `market_stall_items`
  // **nao e uma pilha**: ela carrega preco, rotulo e status por anuncio. O que
  // se usa daqui e a primitiva do personagem mais o razao com contraparte
  // nomeada — ver `core/inventory-owner.js`, sobre `MARKET` ser vocabulario
  // reservado.
  const conn = await db.getConnection();
  const requestId = `stall.add.${character.characterId}.${crypto.randomUUID().slice(0, 18)}`;
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT id, owner_character_id FROM market_stalls WHERE id = ? AND status = ? FOR UPDATE',
      [stallId, 'active']
    );
    const stall = rows[0];
    if (!stall || stall.owner_character_id !== character.characterId) {
      await conn.rollback();
      notify(actorId, 'No such active stall, or it is not yours.');
      return;
    }

    await transactionService.tx.applyInventoryDelta(conn, character.characterId, baseId, -count);
    await transactionService.tx.recordInventoryLedger(conn, {
      characterId: character.characterId,
      ownerType: 'character', ownerRef: String(character.characterId),
      counterpartyType: 'market', counterpartyRef: String(stallId),
      baseId, delta: -count,
      reason: 'stall_list_item', module: MODULE,
      idempotencyKey: requestId
    });

    await conn.query(
      `INSERT INTO market_stall_items (stall_id, base_id, count, price, label, status)
       VALUES (?, ?, ?, ?, ?, 'listed')`,
      [stallId, baseId, count, price, label]
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    const regra = ERROS_DE_REGRA.test(err.message);
    if (!regra) console.error('[market-stalls] addItem transaction failed:', err.message);
    notify(actorId, regra ? err.message : 'The item could not be listed.');
    return;
  } finally {
    conn.release();
  }

  // Cliente APOS o commit. O banco ja e a fonte de verdade; uma falha aqui e
  // reconciliada no proximo login.
  transactionService.tx.applyToClient(actorId, baseId, -count);

  await audit(actorId, 'stall:item_add', `stallId=${stallId} baseId=0x${baseId.toString(16)} count=${count} price=${price}`, stallId);
  notify(actorId, 'Item listed on the stall.');
}

async function removeItem(actorId, itemIdRaw) {
  const character = getCharacter(actorId);
  if (!character) return;

  if (isRateLimited(character.characterId, 'stall_remove')) {
    notify(actorId, 'Wait a moment before using this command again.');
    return;
  }

  const manageAction = actionPolicy.canPerform(character.characterId, 'stall_manage');
  if (!manageAction.allowed) {
    notify(actorId, manageAction.reason || 'You cannot do that now.');
    return;
  }

  const itemId = parsePositiveInt(itemIdRaw, 0);

  // Trava a linha do item ANTES de checar status='listed' — sem isso, removeItem
  // rodando junto de packStall/buyItem no mesmo item podia ambos ler 'listed' e
  // ambos devolver o item (duplicacao). Ver mesmo padrao em buyItem/packStall.
  const conn = await db.getConnection();
  let item = null;
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT msi.*, ms.owner_character_id, ms.id AS stall_id
       FROM market_stall_items msi
       INNER JOIN market_stalls ms ON ms.id = msi.stall_id
       WHERE msi.id = ? AND msi.status = 'listed'
       FOR UPDATE`,
      [itemId]
    );
    item = rows[0];
    if (!item || item.owner_character_id !== character.characterId) {
      await conn.rollback();
      notify(actorId, 'No such stall item, or it is not yours.');
      return;
    }

    await conn.query('UPDATE market_stall_items SET status = ? WHERE id = ?', ['removed', itemId]);

    // Mesma correcao do `packStall`: a devolucao entra na transacao que marcou
    // o anuncio como removido. Fora dela, um erro no `giveItem` deixava o item
    // `removed` na barraca e ausente do inventario — perdido nos dois lugares.
    await transactionService.tx.applyInventoryDelta(conn, character.characterId, item.base_id, item.count);
    await transactionService.tx.recordInventoryLedger(conn, {
      characterId: character.characterId,
      ownerType: 'character', ownerRef: String(character.characterId),
      counterpartyType: 'market', counterpartyRef: String(item.stall_id),
      baseId: item.base_id, delta: item.count,
      reason: 'stall_unlist_item', module: MODULE,
      idempotencyKey: `stall.unlist.${itemId}.${crypto.randomUUID().slice(0, 18)}`
    });

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    console.error('[market-stalls] removeItem transaction failed:', err.message);
    notify(actorId, 'The item could not be removed.');
    return;
  } finally {
    conn.release();
  }

  transactionService.tx.applyToClient(actorId, item.base_id, item.count);
  await audit(actorId, 'stall:item_remove', `itemId=${itemId}`, item.stall_id);
  notify(actorId, 'Item taken off the stall and returned.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Listagem
// ─────────────────────────────────────────────────────────────────────────────

async function listStalls(actorId) {
  const rows = await db.query(
    `SELECT ms.id, ms.name, ms.city_id, c.first_name, c.last_name,
            COUNT(msi.id) AS items
     FROM market_stalls ms
     INNER JOIN characters c ON c.id = ms.owner_character_id
     LEFT JOIN market_stall_items msi ON msi.stall_id = ms.id AND msi.status = 'listed' AND msi.count > 0
     WHERE ms.status = 'active'
     GROUP BY ms.id
     ORDER BY ms.updated_at DESC, ms.created_at DESC
     LIMIT 12`
  );
  if (rows.length === 0) {
    notify(actorId, 'No active stalls.');
    return;
  }
  notify(actorId, rows.map(r => `#${r.id} ${r.name} (${r.items} items)`).join(' | '));
}

async function listItems(actorId, stallIdRaw) {
  const stallId = parsePositiveInt(stallIdRaw, 0);
  const rows = await db.query(
    `SELECT id, base_id, count, price, label
     FROM market_stall_items
     WHERE stall_id = ? AND status = 'listed' AND count > 0
     ORDER BY id`,
    [stallId]
  );
  if (rows.length === 0) {
    notify(actorId, 'This stall has nothing listed.');
    return;
  }
  notify(actorId, rows.map(r => `#${r.id} ${r.label || `0x${Number(r.base_id).toString(16)}`} x${r.count} ${r.price}g`).join(' | '));
}

// ─────────────────────────────────────────────────────────────────────────────
// Compra (refatorado com UUID consistente e idempotency)
// ─────────────────────────────────────────────────────────────────────────────

async function buyItem(actorId, stallIdRaw, itemIdRaw, countRaw, requestId) {
  const buyer = getCharacter(actorId);
  if (!buyer) return;

  const idempotencyKey = normalizePurchaseRequestId(requestId);
  if (!idempotencyKey) {
    notify(actorId, 'Invalid purchase.');
    return;
  }

  if (isRateLimited(buyer.characterId, 'stall_buy', idempotencyKey)) {
    notify(actorId, 'Wait a moment before using this command again.');
    return;
  }

  const buyAction = actionPolicy.canPerform(buyer.characterId, 'stall_buy');
  if (!buyAction.allowed) {
    notify(actorId, buyAction.reason || 'You cannot do that now.');
    return;
  }

  const stallId = parsePositiveInt(stallIdRaw, 0);
  const itemId = parsePositiveInt(itemIdRaw, 0);
  const count = parsePositiveInt(countRaw, 1);

  const conn = await db.getConnection();
  let itemForClient = null;
  try {
    await conn.beginTransaction();

    const replay = await findPurchaseReplay(conn, idempotencyKey);
    if (replay) {
      await conn.commit();
      notify(actorId, `Purchase #${replay.id} was already confirmed.`);
      return { ok: true, replayed: true, saleId: replay.id };
    }

    const [rows] = await conn.query(
      `SELECT msi.*, ms.owner_character_id, ms.city_id, ms.tax_rate, ms.status AS stall_status
       FROM market_stall_items msi
       INNER JOIN market_stalls ms ON ms.id = msi.stall_id
       WHERE msi.id = ? AND msi.stall_id = ?
       FOR UPDATE`,
      [itemId, stallId]
    );
    const item = rows[0];
    if (!item || item.stall_status !== 'active' || item.status !== 'listed' || item.count < count) {
      throw new Error('That item is not available.');
    }
    if (item.owner_character_id === buyer.characterId) {
      throw new Error('You cannot buy from your own stall.');
    }

    const total = item.price * count;
    const taxRate = Number.isFinite(Number(item.tax_rate)) ? Number(item.tax_rate) : DEFAULT_TAX_RATE;
    const taxAmount = Math.floor(total * taxRate);
    const sellerAmount = total - taxAmount;

    // ── Ouro, inventario e ledger pelo core/transaction-service ──────────────
    //
    // Estas sao as primitivas `tx.*`, que participam da transacao ABERTA AQUI —
    // nao as funcoes publicas, que abrem a propria. A distincao e o motivo de
    // elas existirem: a compra move ouro, baixa estoque, credita o vendedor,
    // cobra imposto e entrega o item, e ou tudo commita junto ou nada commita.
    // `removeGold()` seguido de `giveItem()` seriam duas transacoes separadas,
    // e uma falha no meio deixaria o comprador sem ouro e sem item.
    //
    // Ate 06/08/2026 este bloco era SQL escrito a mao aqui dentro: atomico e
    // com ledger, mas era uma segunda implementacao de "como mexer em ouro",
    // fora do arquivo que existe pra ser a unica. O `FOR UPDATE` do saldo e a
    // guarda de saldo negativo estavam duplicados, e correcao no
    // transaction-service nao alcancava esta funcao.
    //
    // ── Em 13/08/2026 este bloco subiu mais um degrau ────────────────────────
    //
    // Ele chamava `tx.applyGoldDelta` duas vezes (comprador e vendedor) e
    // creditava o imposto com `UPDATE cities SET treasury = treasury + ?`
    // solto. Atomico e com ledger para os dois personagens — e **sem nenhuma
    // linha para o imposto**, que era o Achado 2 de
    // `ECONOMY_FRAMEWORK_AUDIT.md`: `cities.treasury` nao tinha como ser
    // conferido contra historico nenhum, e a soma dos deltas de uma venda dava
    // `-5` em vez de zero, com os 5 restantes existindo noutra tabela.
    //
    // Agora sao duas transferencias pelo `economy-service`, e o dinheiro fecha:
    //
    //   comprador → vendedor   (o total cheio)
    //   vendedor  → cidade     (o imposto)
    //
    // O saldo final de cada um e identico ao de antes. O que muda e a historia:
    // o vendedor *ganhou* 100 e *pagou* 5 de imposto, em vez de ter ganho 95 e
    // 5 septims terem aparecido no tesouro sem origem. Modulo de dominio nao
    // fala com as primitivas do motor (ADR 004 §2.3).
    const pagamento = await economyService.transferInTransaction(conn, {
      from: { type: 'character', ref: buyer.characterId },
      to: { type: 'character', ref: item.owner_character_id },
      amount: total,
      reason: 'stall_purchase',
      module: MODULE,
      actorCharacterId: buyer.characterId,
      idempotencyKey: `${idempotencyKey}_pay`
    });
    if (!pagamento.ok) {
      throw new Error(pagamento.code === 'insufficient_funds'
        ? `Not enough gold: you have ${pagamento.balance}, you need ${total}`
        : `Payment refused: ${pagamento.code}`);
    }

    if (taxAmount > 0 && item.city_id) {
      const imposto = await economyService.transferInTransaction(conn, {
        from: { type: 'character', ref: item.owner_character_id },
        to: { type: 'city', ref: item.city_id },
        amount: taxAmount,
        reason: 'stall_tax',
        module: MODULE,
        actorCharacterId: buyer.characterId,
        idempotencyKey: `${idempotencyKey}_tax`
      });
      if (!imposto.ok) throw new Error(`Tax refused: ${imposto.code}`);
    }

    // Estoque da barraca — dominio deste modulo, nao do transaction-service.
    const remaining = item.count - count;
    await conn.query(
      'UPDATE market_stall_items SET count = ?, status = ? WHERE id = ?',
      [remaining, remaining > 0 ? 'listed' : 'sold', itemId]
    );

    await transactionService.tx.applyInventoryDelta(conn, buyer.characterId, item.base_id, count);

    // Registro de venda (historico do mercado, alem do ledger da economia)
    await conn.query(
      `INSERT INTO market_stall_sales
        (stall_id, seller_character_id, buyer_character_id, base_id, count, unit_price, tax_amount, city_id, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [stallId, item.owner_character_id, buyer.characterId, item.base_id, count, item.price, taxAmount, item.city_id, idempotencyKey]
    );

    // As duas pernas de ouro ja foram gravadas por `transferInTransaction`
    // acima, com `transfer_id` ligando comprador e vendedor — o que estas duas
    // chamadas manuais de `recordGoldLedger` nao conseguiam fazer. O ledger de
    // item continua sendo escrito aqui: a entrega nao e uma transferencia de
    // ouro, e o dono do outro lado e a barraca.
    await transactionService.tx.recordInventoryLedger(conn, {
      characterId: buyer.characterId,
      ownerType: 'character', ownerRef: String(buyer.characterId),
      counterpartyType: 'market', counterpartyRef: String(stallId),
      baseId: item.base_id, delta: count,
      reason: 'stall_purchase', module: MODULE, idempotencyKey: `${idempotencyKey}_buy_inv`
    });

    await conn.commit();
    itemForClient = { baseId: item.base_id, count, total, taxAmount, sellerCharId: item.owner_character_id };
  } catch (err) {
    await conn.rollback();
    // `err.message` ia direto pro jogador, inclusive quando era erro de SQL —
    // vazando nome de tabela e coluna pra tela de quem clicou em comprar. As
    // mensagens de regra continuam passando (o jogador precisa saber que o
    // ouro nao bastou); o resto vira uma frase generica e o detalhe fica no log.
    console.error(`[market-stalls] Compra falhou (stall=${stallId} item=${itemId} comprador=${buyer.characterId}):`, err.message);
    notify(actorId, ERROS_DE_REGRA.test(err.message) ? err.message : 'The purchase could not be made.');
    return;
  } finally {
    conn.release();
  }

  // Aplicar no cliente APOS commit (BD e fonte de verdade)
  addItemToClient(actorId, itemForClient.baseId, itemForClient.count);
  await audit(actorId, 'stall:buy', `stallId=${stallId} itemId=${itemId} count=${count} total=${itemForClient.total} tax=${itemForClient.taxAmount} key=${idempotencyKey}`, stallId);
  notify(actorId, `Bought for ${itemForClient.total}g.`);

  // Notificar o vendedor (se online)
  try {
    const sellerActorId = commands.getActiveActorByCharacterId(itemForClient.sellerCharId);
    if (sellerActorId) {
      notify(sellerActorId, `Sold: x${count} for ${itemForClient.total}g (tax: ${itemForClient.taxAmount}g).`);
    }
  } catch (_) { /* vendedor offline, ignora */ }
  return { ok: true, replayed: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// Licencas e fiscalizacao
// ─────────────────────────────────────────────────────────────────────────────

async function issueLicense(actorId, targetActorRaw, cityId, daysRaw) {
  if (!await hasStallPermission(actorId, PERMISSIONS.STALL_ISSUE_LICENSE, cityId)) {
    notify(actorId, 'You may not issue licenses.');
    return;
  }
  const targetActorId = parseActorId(targetActorRaw);
  const target = getCharacter(targetActorId);
  const issuer = getCharacter(actorId);
  const days = Math.min(parsePositiveInt(daysRaw, 7), 90);
  if (!target || !cityId) {
    notify(actorId, 'Usage: /stalllicense <player#> <cityId> <days>');
    return;
  }

  await db.query(
    `INSERT INTO market_stall_licenses
      (character_id, city_id, license_type, status, expires_at, issued_by_character_id)
     VALUES (?, ?, 'street_vendor', 'active', DATE_ADD(NOW(), INTERVAL ? DAY), ?)`,
    [target.characterId, cityId, days, issuer?.characterId || null]
  );
  await audit(actorId, 'license:issue', `target=${target.characterId} city=${cityId} days=${days}`);
  notify(actorId, 'License issued.');
  notify(targetActorId, `You received a merchant license in ${cityId} for ${days} days.`);
}

async function inspectStall(actorId, stallIdRaw) {
  const stallId = parsePositiveInt(stallIdRaw, 0);
  const rows = await db.query('SELECT * FROM market_stalls WHERE id = ?', [stallId]);
  const stall = rows[0];
  if (!stall) {
    notify(actorId, 'No such stall.');
    return;
  }
  if (!await hasStallPermission(actorId, PERMISSIONS.STALL_INSPECT, stall.city_id)) {
    notify(actorId, 'You may not inspect stalls.');
    return;
  }

  const license = await hasActiveLicense(stall.owner_character_id, stall.city_id);
  const items = await db.query(
    `SELECT id, base_id, count, price, label FROM market_stall_items
     WHERE stall_id = ? AND status = 'listed'`,
    [stallId]
  );
  notify(actorId, `Stall #${stall.id} ${stall.name} | status=${stall.status} | license=${license ? 'active' : 'none'} | items=${items.length}`);
}

async function suspendStall(actorId, stallIdRaw, reason) {
  const stallId = parsePositiveInt(stallIdRaw, 0);
  const rows = await db.query('SELECT * FROM market_stalls WHERE id = ?', [stallId]);
  const stall = rows[0];
  if (!stall) {
    notify(actorId, 'No such stall.');
    return;
  }
  if (!await hasStallPermission(actorId, PERMISSIONS.STALL_SUSPEND, stall.city_id)) {
    notify(actorId, 'You may not suspend stalls.');
    return;
  }
  await db.query('UPDATE market_stalls SET status = ?, updated_at = NOW() WHERE id = ?', ['suspended', stallId]);
  await audit(actorId, 'stall:suspend', `stallId=${stallId} reason=${reason || 'sem motivo'}`, stallId);
  notify(actorId, 'Stall suspended.');
}

/**
 * Confisca item de barraca.
 * Design: itens confiscados sao DESTRUIDOS permanentemente (removidos da economia).
 * Isso e intencional para RP (contrabando apreendido e destruido) e seguranca
 * (guardas nao podem abusar para transferir itens para si mesmos).
 * O log completo em market_stall_audit + confiscations garante rastreabilidade.
 */
async function confiscateItem(actorId, itemIdRaw, reason) {
  const itemId = parsePositiveInt(itemIdRaw, 0);
  const rows = await db.query(
    `SELECT msi.*, ms.city_id, ms.owner_character_id, ms.id AS stall_id
     FROM market_stall_items msi
     INNER JOIN market_stalls ms ON ms.id = msi.stall_id
     WHERE msi.id = ? AND msi.status = 'listed'`,
    [itemId]
  );
  const item = rows[0];
  if (!item) {
    notify(actorId, 'No such item.');
    return;
  }
  if (!await hasStallPermission(actorId, PERMISSIONS.STALL_CONFISCATE, item.city_id)) {
    notify(actorId, 'You may not confiscate goods.');
    return;
  }

  // Only while still listed: someone may have bought it since the read above.
  const taken = await db.query("UPDATE market_stall_items SET status = ? WHERE id = ? AND status = 'listed'", ['confiscated', itemId]);
  if (!taken || !taken.affectedRows) {
    notify(actorId, 'No such item.');
    return;
  }
  await db.query(
    `INSERT INTO confiscations (target_character_id, officer_character_id, base_id, count, reason)
     VALUES (?, ?, ?, ?, ?)`,
    [item.owner_character_id, getCharacter(actorId)?.characterId || null, item.base_id, item.count, reason || 'confisco de barraca']
  ).catch((err) => {
    console.error('[market-stalls] Failed to record confiscation:', err.message);
  });
  await audit(actorId, 'stall:item_confiscate', `itemId=${itemId} owner=${item.owner_character_id} baseId=0x${Number(item.base_id).toString(16)} count=${item.count} reason=${reason || 'sem motivo'}`, item.stall_id);
  notify(actorId, 'Item confiscated from the stall and destroyed.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Expiracao automatica de barracas
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verifica e expira barracas cujo rent_paid_until ja passou.
 * Itens restantes sao devolvidos ao dono via inventario persistente.
 * Deve ser chamada periodicamente (ex: a cada 5 minutos via setInterval no init).
 *
 * @returns {Promise<number>} quantidade de barracas expiradas
 */
async function expireStalls() {
  const expired = await db.query(
    `SELECT id, owner_character_id, visual_ref_id FROM market_stalls
     WHERE status = 'active'
       AND rent_paid_until IS NOT NULL
       AND rent_paid_until < NOW()`
  );

  if (expired.length === 0) return 0;

  for (const stall of expired) {
    // Devolver itens ao dono
    const items = await db.query(
      `SELECT id, base_id, count FROM market_stall_items
       WHERE stall_id = ? AND status = 'listed' AND count > 0`,
      [stall.id]
    );

    const ownerActorId = commands.getActiveActorByCharacterId(stall.owner_character_id);

    for (const item of items) {
      // giveItem precisa de actorId; se o dono nao esta online, os itens ficam no BD
      // e serao sincronizados na proxima reconexao via reconciliacao
      await inventory.giveItem(ownerActorId || 0, stall.owner_character_id, item.base_id, item.count, 'stall_expire_return', MODULE);
      await db.query('UPDATE market_stall_items SET status = ? WHERE id = ?', ['removed', item.id]);
    }

    await db.query('UPDATE market_stalls SET status = ?, updated_at = NOW() WHERE id = ?', ['expired', stall.id]);

    // Desativar visual se existir
    if (typeof mp !== 'undefined' && stall.visual_ref_id) {
      try {
        mp.set(stall.visual_ref_id, 'isDisabled', true);
      } catch (err) {
        console.error('[market-stalls] Failed to disable expired stall visual:', err.message);
      }
    }

    // Notificar dono se online
    if (ownerActorId) {
      notify(ownerActorId, `Your stall #${stall.id} expired. The goods are back in your inventory.`);
    }

    await audit(0, 'stall:expire', `stallId=${stall.id} owner=${stall.owner_character_id} items=${items.length}`, stall.id);
    console.log(`[market-stalls] Stall #${stall.id} expired, ${items.length} items returned to owner ${stall.owner_character_id}.`);
  }

  return expired.length;
}

/**
 * Resumo de economia/mercado do próprio personagem, para o painel do jogador.
 * Não altera nenhum estado — apenas leitura.
 * @param {number} actorId
 * @returns {Promise<object|null>}
 */
async function getMyEconomySummary(actorId) {
  const character = getCharacter(actorId);
  if (!character) return null;

  const myStalls = await db.query(
    `SELECT ms.id, ms.name, ms.status, COUNT(msi.id) AS items
     FROM market_stalls ms
     LEFT JOIN market_stall_items msi ON msi.stall_id = ms.id AND msi.status = 'listed' AND msi.count > 0
     WHERE ms.owner_character_id = ? AND ms.status = 'active'
     GROUP BY ms.id
     ORDER BY ms.updated_at DESC`,
    [character.characterId]
  ).catch(() => []);

  let localTax = DEFAULT_TAX_RATE;
  try {
    const loc = getLoc(actorId);
    const cityId = await getNearestCityId(loc);
    localTax = await getCityTaxRate(cityId);
  } catch (err) {
    console.error('[market-stalls] Falha ao resolver imposto local para painel:', err.message);
  }

  return {
    stalls: myStalls.map(s => ({ id: s.id, name: s.name, status: s.status, items: Number(s.items) || 0 })),
    localTaxRate: localTax
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Comandos
// ─────────────────────────────────────────────────────────────────────────────

function commandDefs() {
  return [
    {
      name: '/stallplace',
      description: '[Stall] Set up a stall where you stand',
      usage: '/stallplace <name>',
      handler: (actorId, args) => placeStall(actorId, args)
    },
    {
      name: '/stallpack',
      description: '[Stall] Pack up your stall',
      usage: '/stallpack <stallId>',
      handler: (actorId, args) => packStall(actorId, args.trim())
    },
    {
      name: '/stalladd',
      description: '[Stall] List an item from your inventory',
      usage: '/stalladd <stallId> <baseId> <count> <price> <label>',
      handler: (actorId, args) => {
        const [stallId, baseId, count, price, ...label] = args.split(' ');
        addItem(actorId, stallId, baseId, count, price, label.join(' '));
      }
    },
    {
      name: '/stallremove',
      description: '[Stall] Remove a listed item',
      usage: '/stallremove <itemId>',
      handler: (actorId, args) => removeItem(actorId, args.trim())
    },
    {
      name: '/stalls',
      description: '[Stall] List active stalls',
      usage: '/stalls',
      handler: (actorId) => listStalls(actorId)
    },
    {
      name: '/stallitems',
      description: '[Stall] List the items of a stall',
      usage: '/stallitems <stallId>',
      handler: (actorId, args) => listItems(actorId, args.trim())
    },
    {
      name: '/stallbuy',
      description: '[Stall] Buy a listed item',
      usage: '/stallbuy <stallId> <itemId> <count>',
      handler: (actorId, args) => {
        const [stallId, itemId, count] = args.split(' ');
        buyItem(actorId, stallId, itemId, count);
      }
    },
    {
      name: '/stalllicense',
      description: '[Gov] Issue a merchant license',
      usage: '/stalllicense <player#> <cityId> <days>',
      handler: (actorId, args) => {
        const [targetActor, cityId, days] = args.split(' ');
        issueLicense(actorId, targetActor, cityId, days);
      }
    },
    {
      name: '/stallinspect',
      description: '[Inspector] Inspect a stall',
      usage: '/stallinspect <stallId>',
      handler: (actorId, args) => inspectStall(actorId, args.trim())
    },
    {
      name: '/stallsuspend',
      description: '[Inspector] Suspend a stall',
      usage: '/stallsuspend <stallId> <reason>',
      handler: (actorId, args) => {
        const [stallId, ...reason] = args.split(' ');
        suspendStall(actorId, stallId, reason.join(' '));
      }
    },
    {
      name: '/stallconfiscate',
      description: '[Inspector] Confiscate a listed item',
      usage: '/stallconfiscate <itemId> <reason>',
      handler: (actorId, args) => {
        const [itemId, ...reason] = args.split(' ');
        confiscateItem(actorId, itemId, reason.join(' '));
      }
    }
  ];
}

/*
 * `getInteractionSections` e `handleInteractionAction` foram REMOVIDAS em
 * 13/08/2026.
 *
 * As duas so eram alcancaveis por dentro do `governance-service.js`, que as
 * chamava com um `require('./market-stalls-service')` por nome fixo — o
 * acoplamento que o Interaction Framework existe para eliminar. Hoje quem
 * declara as acoes de barraca e `registerStallInteractions()`, logo abaixo.
 *
 * Duas coisas mudaram de comportamento junto, e nenhuma e perda:
 *
 *   - `stall.manage` saiu do menu. Ele dependia do ramo `isSelf`, que ja era
 *     INALCANCAVEL: a governanca recusava `actorId === targetActorId` antes de
 *     chegar aqui (`CORE_FRAMEWORK_AUDIT.md` §6.7a). O comando de chat continua
 *     sendo o caminho, e a acao volta ao menu quando `object`/`container`
 *     ganharem resolvedor e a barraca virar alvo de verdade.
 *   - `stall.buy` passou a ter alcance e deduplicacao de verdade. A vitrine
 *     aparecia para quem estivesse na mesma celula, a qualquer distancia, e o
 *     `requestId` chegava e era ignorado.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Lifecycle
// ─────────────────────────────────────────────────────────────────────────────

let _expirationTimer = null;
let _rateLimitCleanupTimer = null;

/**
 * Declara as ações de barraca no Interaction Framework.
 *
 * Este arquivo é a prova do §23 do pedido: até 13/08/2026, para a barraca
 * aparecer no menu de interação, era o `governance-service.js` que precisava
 * `require('./market-stalls-service')` dentro de `getInteractionActions`.
 * Agora quem tem a ação é quem a declara, e a governança não conhece mais este
 * módulo.
 *
 * O alvo continua sendo **o dono da barraca**, não a barraca. É honesto com o
 * que existe hoje: não há resolvedor de `container` nem de `object`, e inventar
 * um contra APIs do SkyMP que este projeto nunca exercitou seria pior que a
 * ausência. Quando `object` ganhar resolvedor, muda o `target` do descritor e
 * o resto continua igual.
 */
function registerStallInteractions() {
  // Reinicializar o serviço re-declara o conjunto **deste** módulo, em vez de
  // colidir com o que ele mesmo registrou antes. Ids de outro módulo continuam
  // protegidos: `unregisterModule` só remove os próprios.
  interactionRegistry.unregisterModule(MODULE);

  /**
   * A barraca ativa do alvo, ou `null`. Consultada no `canSee` e de novo no
   * `execute`: a barraca pode ter sido empacotada entre um e outro.
   */
  async function stallDoAlvo(characterId) {
    const rows = await db.query(
      `SELECT id, name FROM market_stalls WHERE owner_character_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 1`,
      [characterId]
    );
    return rows.length > 0 ? rows[0] : null;
  }

  const comum = {
    module: MODULE,
    target: interactionRegistry.TARGET_TYPES.PLAYER,
    section: 'barraca',
    distance: STALL_INTERACTION_RANGE,
    canSee: async ctx => Boolean(await stallDoAlvo(ctx.target.characterId))
  };

  interactionRegistry.register({
    ...comum,
    id: 'stall.view', label: 'View goods', order: 10,
    // Ler uma vitrine não é evento de arbitragem. Gravar isso encheria
    // `audit_logs` de linhas que ninguém vai consultar — §20 do pedido.
    audit: interactionRegistry.AUDIT_LEVELS.TRACE,
    execute: async ctx => {
      const stall = await stallDoAlvo(ctx.target.characterId);
      if (!stall) throw new Error('The stall is no longer active.');
      return listItems(ctx.actorId, stall.id);
    }
  });

  interactionRegistry.register({
    ...comum,
    id: 'stall.buy', label: 'Buy item', order: 20,
    audit: interactionRegistry.AUDIT_LEVELS.ECONOMY,
    // Compra move ouro e item. O `requestId` já existia no payload e era
    // descartado; agora ele deduplica de verdade, e `buyItem` continua
    // recebendo-o para a idempotência de banco (migration v13).
    idempotent: true,
    schema: {
      itemId: { type: 'int', label: 'Item number on the stall', min: 1, required: true },
      count: { type: 'int', label: 'Quantity', min: 1, default: 1 }
    },
    execute: async ctx => {
      const stall = await stallDoAlvo(ctx.target.characterId);
      if (!stall) throw new Error('The stall is no longer active.');
      return buyItem(ctx.actorId, stall.id, ctx.data.itemId, ctx.data.count, ctx.requestId);
    }
  });

  /**
   * PLAYER_ACTION_SHORTCUTS_PLAN.md Fase 3: `/stallpack` e `/stallremove`
   * no menu de interação. Diferente de `stall.view`/`stall.buy` (o CLIENTE
   * interagindo com o DONO), estas duas são o dono gerenciando a própria
   * barraca — não há uma segunda pessoa envolvida, então o alvo é
   * `TARGET_TYPES.SELF` (mesmo vocabulário que `character.dashboard` já
   * usa, `core/character-dashboard-bridge.js`), não `PLAYER`.
   *
   * ⚠️ Acoplamento herdado, não introduzido aqui: o resolvedor de `SELF` só
   * existe quando `character-dashboard-bridge` inicializa, e esse módulo
   * está atrás de `ENABLE_INTERACTION_PROMPT` (`phase0-basic.js`) — a flag
   * do prompt `[E]`, não uma flag própria de "o alvo SELF existe". Com essa
   * flag desligada, estas duas ações ficam registradas mas inalcançáveis
   * (o pedido falha no resolvedor com "tipo de alvo nao suportado", falha
   * fechada e nomeada, não um menu quebrado em silêncio). Vale revisitar se
   * `SELF` devia nascer com o módulo `interaction` em vez de com o prompt —
   * fora do escopo desta fase.
   */
  async function temBarracaAtiva(actorId) {
    const character = getCharacter(actorId);
    return character ? stallDoAlvo(character.characterId) : null;
  }

  interactionRegistry.register({
    module: MODULE,
    id: 'stall.pack',
    target: interactionRegistry.TARGET_TYPES.SELF,
    section: 'barraca',
    label: 'Pack up stall',
    order: 30,
    audit: interactionRegistry.AUDIT_LEVELS.GAMEPLAY,
    canSee: async ctx => Boolean(await temBarracaAtiva(ctx.actorId)),
    execute: async ctx => {
      const stall = await temBarracaAtiva(ctx.actorId);
      if (!stall) throw new Error('You have no active stall.');
      return packStall(ctx.actorId, stall.id);
    }
  });

  interactionRegistry.register({
    module: MODULE,
    id: 'stall.remove',
    target: interactionRegistry.TARGET_TYPES.SELF,
    section: 'barraca',
    label: 'Remove a listed item',
    order: 31,
    audit: interactionRegistry.AUDIT_LEVELS.GAMEPLAY,
    schema: {
      itemId: { type: 'int', label: 'Listed item number', min: 1, required: true }
    },
    canSee: async ctx => Boolean(await temBarracaAtiva(ctx.actorId)),
    execute: async ctx => removeItem(ctx.actorId, ctx.data.itemId)
  });
}

async function initMarketStallsService() {
  loadVisualConfig();
  actionPolicy.registerAction('stall_place', ['gameplay'], 'Montar barraca');
  actionPolicy.registerAction('stall_manage', ['gameplay', 'trade'], 'Gerenciar barraca');
  actionPolicy.registerAction('stall_buy', ['gameplay', 'trade'], 'Comprar em barraca');
  registerStallInteractions();

  // Verificacao periodica de barracas expiradas (5 minutos)
  _expirationTimer = setInterval(async () => {
    try {
      const count = await expireStalls();
      if (count > 0) {
        console.log(`[market-stalls] Expiration check: ${count} stalls expired.`);
      }
    } catch (err) {
      console.error('[market-stalls] Expiration check failed:', err.message);
    }
  }, 5 * 60 * 1000);

  // Limpeza periodica de rate limits antigos (30 segundos)
  _rateLimitCleanupTimer = setInterval(_cleanupRateLimits, 30_000);

  initialized = true;
  console.log('[market-stalls] Market stalls service initialized.');
}

function shutdownMarketStallsService() {
  if (_expirationTimer) { clearInterval(_expirationTimer); _expirationTimer = null; }
  if (_rateLimitCleanupTimer) { clearInterval(_rateLimitCleanupTimer); _rateLimitCleanupTimer = null; }
  _rateLimits.clear();
  initialized = false;
}

module.exports = {
  PERMISSIONS,
  commandDefs,
  initMarketStallsService,
  shutdownMarketStallsService,
  placeStall,
  packStall,
  addItem,
  removeItem,
  listStalls,
  listItems,
  getMyEconomySummary,
  buyItem,
  issueLicense,
  inspectStall,
  suspendStall,
  confiscateItem,
  expireStalls,
  isInitialized: () => initialized
};
