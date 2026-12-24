/**
 * admin-service.js
 * Staff commands with mandatory auditing.
 *
 * IMPORTANT: Staff authority is derived EXCLUSIVELY from the `staff_roles` table.
 * The `vip_level` field in `accounts` is ONLY for monetization (VIP/Supporter).
 * NEVER use vip_level as a criterion for administrative permissions.
 */
const db = require('./database');
const commands = require('./commands');
const identity = require('./identity-service');
const moderationLog = require('./core/moderation-log');
const { actorRef } = require('./core/papyrus');
const skymp = require('./core/skymp-adapter');

// Roles and permissions by level
//
// `manage_recipes` exists separately from `add_item` on purpose. `add_item` is
// a specific, audited action — "give this item to this player", with the scope
// of a single person. A recipe is a permanent rule that **every** player uses,
// as many times as they want: it is a mint, not a gift. Reusing `add_item`
// for recipes would make anyone auditing "who can add_item?" receive the wrong
// answer about who can reshape the crafting economy — which is the same class
// of numeric-level thinking that this table has already paid dearly to
// eliminate: a permission that means something other than what its name says.
//
// `reveal_identity` (07/08/2026) is born from the same criterion and against
// the same easy candidate. The obvious choice would be to attach identity
// revelation to `view_audit` — "staff reading records" — and that is wrong
// for two independent reasons: `view_audit` means reading what STAFF did, not
// breaking a PLAYER'S anonymity, so anyone auditing "who can view_audit?"
// would receive the wrong answer about who can unmask someone; and
// `view_audit` belongs to moderators, so reusing it would expand that power
// to the entire front line without anyone having decided that.
//
// It stays under `admin`/`owner`, outside moderator, on the same tier as
// `add_item`, `set_gold`, and `retire_character`. The argument is not the
// asset-related one from §7.4 — revealing moves nothing. The point is that
// **no other staff action is irreversible in the way this one is**: a kick
// ends when the person reconnects, granted gold can be restored by another
// `/setgold`, and even `/permakill` is a soft-delete. A revealed identity
// cannot be unrevealed — it becomes part of the knowledge of whoever saw it,
// and `audit_logs` records that it happened without any way to undo it. The
// value of the anonymity system is inversely proportional to how many people
// can bypass it, and moderator is the most numerous and least filtered role.
//
// What remains open, in the format of PARKED_SERVICES_DECISION.md §7.4: if
// actual operation shows that metagaming reports arrive faster than admin can
// respond, the answer is NOT to give `reveal_identity` to moderators — it is
// to design a scoped variant (reveal only those who are part of an open
// report). Expanding the role would solve the queue by creating the very
// problem the permission exists to avoid.
//
// `run_world_probe` (08/08/2026) covers the observation tools of Phase 0 —
// `/faunacensus` and `/corpseprobe`, Parts 1 and 2 of §16 of
// `HOSTILE_MOB_ACTIVATION_DECISION.md`. It is born from the same criterion as
// the two above, and against the same easy candidate.
//
// The obvious choice would be `view_audit` — "staff looking at the server" —,
// and that is wrong for the usual reason: `view_audit` means reading what
// STAFF did, not searching the world or writing to an actor's inventory.
// Anyone auditing "who can view_audit?" would receive the wrong answer about
// who can empty a corpse.
//
// It remains outside moderator because one of the two tools **writes**: the
// probe empties the target actor's inventory to prove that writing works, and
// then restores it afterward. Restoration can fail. The census alone would be
// harmless enough for moderators — but splitting it into two permissions would
// give this project one more permission to justify without anyone having asked
// for it, and both tools run in the same session, by the same person.
//
// `manage_skills` (21/11/2026) is skills-service.js: grant skill/soul EXP, set
// levels, Legendary (100 is admin-only by design), attributes, resets.
//
// `god_mode` (28/11/2026) is god-mode-service.js: /god and the panel toggle.
//
// `spawn_npc` (19/11/2026) is for the Creatures tab of the F8 admin panel
// (admin-panel-service.js): placing an NPC or creature in front of the staff
// member. Not `add_item` — a creature is not a gift to one player, it is a
// new actor in a shared world that can fight, block a road or ruin a scene —
// and not moderator, for the same reason `add_item` is not: it changes the
// world, it does not police it.
// Staff ranks, highest first (12/12/2026):
//   owner      Founder / Owner: started the project, heads the council.
//   councilor  Councilor (head staff): guides the realm and makes the
//              changes the council elects (the world-changing tools).
//   senior     Senior Staff: not decided yet; staff tools plus items, gold,
//              creatures and skills.
//   admin      Staff / Jarls: see the rules are followed and hand out the
//              punishments. Stored as 'admin' so existing rows keep working.
//   moderator  Moderator: keeps Discord in line; in game, the basic tools.
//   advisor    Advisor: the first step into staff; checks events follow lore
//              and helps staff and players.
const ADVISOR_PERMISSIONS = ['teleport', 'view_audit'];
const MODERATOR_PERMISSIONS = [...ADVISOR_PERMISSIONS, 'kick', 'manage_whitelist', 'kill_cell'];
const STAFF_PERMISSIONS = [...MODERATOR_PERMISSIONS, 'ban', 'retire_character', 'reveal_identity', 'god_mode', 'manage_holdstones', 'manage_recipes','manage_weather','announce',"staff_disguise"];
const SENIOR_PERMISSIONS = [...STAFF_PERMISSIONS, 'add_item', 'set_gold', 'spawn_npc', 'manage_skills'];
const COUNCILOR_PERMISSIONS = [...SENIOR_PERMISSIONS, 'run_world_probe', 'manage_wildlife', 'manage_borders'];
const ROLE_PERMISSIONS = {
  advisor:   ADVISOR_PERMISSIONS,
  moderator: MODERATOR_PERMISSIONS,
  admin:     STAFF_PERMISSIONS,
  senior:    SENIOR_PERMISSIONS,
  councilor: COUNCILOR_PERMISSIONS,
  owner:     [...COUNCILOR_PERMISSIONS, 'manage_staff']
};

/** Staff roles, highest first. */
const STAFF_ROLE_ORDER = Object.freeze(['owner', 'councilor', 'senior', 'admin', 'moderator', 'advisor']);
/** What players see for each role. */
const ROLE_NAMES = Object.freeze({
  owner: 'Founder',
  councilor: 'Councilor',
  senior: 'Senior Staff',
  admin: 'Staff',
  moderator: 'Moderator',
  advisor: 'Advisor'
});


// In-memory cache: actorId → { role, permissions: Set<string> }
// Loaded in the whitelist from the staff_roles table (not from vip_level)
const staffCache = new Map();

/**
 * Loads a staff role for an account from the database.
 * Called on login by whitelist.js.
 *
 * @param {number} actorId
 * @param {number} accountId - Account ID (not vip_level!)
 */
async function registerStaffRole(actorId, accountId) {
  try {
    const rows = await db.query(
      `SELECT role FROM staff_roles WHERE account_id = ?`,
      [accountId]
    );

    if (rows.length === 0) {
      // Account does not have a staff role
      return;
    }

    const role = rows[0].role;
    const permissions = new Set(ROLE_PERMISSIONS[role] || []);
    staffCache.set(actorId, { role, permissions });
	//a hide flaced save from a disguise thgat never ended would make this staff member invisible.
	    try { require('./staff-disguise-service').clearStale(actorId); } catch (err) { console.error('[admin] Could not clear a stale disguise flag:', err.message); }
    console.log(`[admin] Actor ${actorId.toString(16)} registered as staff (role: ${role}, permissions: ${[...permissions].join(', ')})`);
  } catch (err) {
    console.error(`[admin] Error loading staff role for account ${accountId}:`, err.message);
  }
}

/**
 * Removes the staff cache on disconnect.
 * @param {number} actorId
 */
function removeStaffRole(actorId) {
  staffCache.delete(actorId);
}

/** Every permission that exists, derived from roles. Source for the validation below. */
const KNOWN_PERMISSIONS = new Set(Object.values(ROLE_PERMISSIONS).flat());

/**
 * Checks whether an actor has a specific permission.
 *
 * @param {number} actorId
 * @param {string} permission - 'kick', 'ban', 'teleport', 'add_item', 'set_gold', etc.
 * @returns {boolean}
 *
 * About argument validation: twelve calls in the PARKED modules pass a
 * NUMBER (`hasPermission(actorId, 20)`), inherited from an old staff-level
 * model. Since `permissions` is a `Set` of strings, `Set.has(20)` is always
 * `false` — the check "worked" in the sense that it never crashed, and denied
 * everything silently.
 *
 * A permission name that does not exist is equally dangerous in the opposite
 * direction: whoever writes `hasPermission(actorId, 'manage_factions')`
 * thinks they created a rule, and instead created a door that never opens.
 *
 * In both cases we prefer to scream in the log rather than silently deny it.
 * We do not throw an exception because that would break the player's command
 * due to a programming error — denying is the safe result, the log is what
 * causes someone to fix it.
 */
function hasPermission(actorId, permission) {
  if (typeof permission !== 'string') {
    console.error(
      `[admin] hasPermission received ${typeof permission} (${JSON.stringify(permission)}) instead of a permission name. ` +
      `Probably an old numeric level; use one of: ${[...KNOWN_PERMISSIONS].join(', ')}. Denied.`
    );
    return false;
  }
  if (!KNOWN_PERMISSIONS.has(permission)) {
    console.error(
      `[admin] hasPermission received an unknown permission '${permission}'. ` +
      `No role grants it, so it will always deny. Known permissions: ${[...KNOWN_PERMISSIONS].join(', ')}.`
    );
    return false;
  }

  const staff = staffCache.get(actorId);
  if (!staff) return false;
  return staff.permissions.has(permission);
}

/**
 * Returns the staff role of an actor, or null if they are not staff.
 * @param {number} actorId
 * @returns {string|null}
 */
function getRole(actorId) {
  const staff = staffCache.get(actorId);
  return staff ? staff.role : null;
}

/**
 * Records a staff action in audit_log.
 */
async function auditLog(actorAccountId, targetAccountId, action, details) {
  try {
    await db.query(
      'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
      [action, actorAccountId, targetAccountId || null, details || null]
    );
  } catch (err) {
    console.error('[admin] Failed to write audit_log:', err.message);
  }
}

/**
 * /anim [actorId] [animName] - Reproduz animação em ator (para eventos RP)
 * permission: 'teleport' (nível moderador+)
 */
async function playAnimation(actorId, targetActorId, animName) {
  if (!hasPermission(actorId, 'teleport')) {
    sendDenied(actorId);
    return;
  }
  if (typeof mp !== 'undefined') {
    mp.callPapyrusFunction('method', 'Actor', 'PlayIdle', actorRef(targetActorId), [animName]);
  }
  const charData = commands.getActiveCharacterData(actorId);
  const targetData = commands.getActiveCharacterData(targetActorId);
  await auditLog(
    charData?.accountId, targetData?.accountId,
    'staff:playAnimation',
    `role=${getRole(actorId)} anim=${animName} target=${targetActorId.toString(16)}`
  );
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) played animation '${animName}' on ${targetActorId.toString(16)}`);
}

/**
 * /additem [actorId] [baseId] [count] - Entrega item a jogador (eventos, testes)
 * permission: 'add_item' (nível admin+)
 */
async function giveItemAdmin(actorId, targetActorId, baseId, count) {
  if (!hasPermission(actorId, 'add_item')) {
    sendDenied(actorId);
    return false;
  }
  const transactionService = require('./core/transaction-service');
  const targetChar = commands.getActiveCharacterData(targetActorId);
  if (!targetChar) {
    sendDenied(actorId);
    return false;
  }

  // Confere o FormID contra os plugins carregados antes de gravar.
  //
  // `/additem <actorId> <baseId> <count>` recebe o baseId digitado à mão, em
  // hexadecimal, no meio de uma linha de chat. Um dígito errado cai em
  // qualquer record do jogo — uma célula, uma quest, um som — e antes disto o
  // servidor gravava `character_inventory` do mesmo jeito: o item nunca
  // aparecia in-game, mas ocupava linha no banco e no ledger, e ninguém
  // descobria até alguém conferir inventário à mão.
  //
  // A checagem só nega quando tem certeza (ver core/espm.js): se a API não
  // estiver disponível, deixa passar.
  const espm = require('./core/espm');
  const veredito = espm.pareceItem(baseId);
  if (!veredito.ok) {
    commands.sendNotification(actorId, `[Staff] Invalid item: ${veredito.motivo}.`);
    console.warn(`[admin] ${actorId.toString(16)} tentou dar 0x${baseId.toString(16)}: ${veredito.motivo}`);
    return false;
  }

  const success = await transactionService.giveItem({
    actorId: targetActorId,
    characterId: targetChar.characterId,
    baseId,
    count,
    reason: 'admin_give',
    module: 'admin'
  });

  if (!success) {
    commands.sendNotification(actorId, '[Staff] Could not give the item.');
    return false;
  }

  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(
    charData?.accountId, targetChar.accountId,
    'staff:addItem',
    `role=${getRole(actorId)} baseId=0x${baseId.toString(16)} count=${count}`
  );
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) gave 0x${baseId.toString(16)} x${count} to ${targetActorId.toString(16)}`);
  return true;
}

/**
 * /clearitem <player#> <baseId> - Removes every copy of an item from a
 * character: from SkyMP's own copy of the inventory (the one the game copies
 * back to the player every 5 s), from character_inventory and from
 * character_inventory_pending. For items that keep coming back after being
 * dropped, e.g. thousands of spell tomes spawned with the F8 panel.
 * Permission: 'add_item' (the same power as giving it).
 */
async function clearItemAdmin(actorId, targetActorId, baseId) {
  if (!hasPermission(actorId, 'add_item')) {
    sendDenied(actorId);
    return false;
  }
  if (!Number.isSafeInteger(baseId) || baseId <= 0) {
    commands.sendNotification(actorId, '[Staff] Usage: /clearitem <player#> <baseId in hex>');
    return false;
  }
  if (baseId === 0x0000000f) {
    commands.sendNotification(actorId, '[Staff] Gold is the character balance: use /setgold.');
    return false;
  }
  const targetChar = commands.getActiveCharacterData(targetActorId);
  if (!targetChar) {
    commands.sendNotification(actorId, '[Staff] That player is not online.');
    return false;
  }
  const { baseRef } = require('./core/papyrus');
  const transactionService = require('./core/transaction-service');

  let inGame = 0;
  if (typeof mp !== 'undefined') {
    try {
      const n = Number(mp.callPapyrusFunction('method', 'ObjectReference', 'GetItemCount', actorRef(targetActorId), [baseRef(baseId)]));
      inGame = Number.isFinite(n) && n > 0 ? n : 0;
      if (inGame > 0) {
        mp.callPapyrusFunction('method', 'ObjectReference', 'RemoveItem', actorRef(targetActorId), [baseRef(baseId), inGame, true, null]);
      }
    } catch (err) {
      console.error(`[admin] clearitem 0x${baseId.toString(16)} on ${targetActorId.toString(16)} failed in game:`, err.message);
      commands.sendNotification(actorId, '[Staff] Could not remove the item in game.');
      return false;
    }
  }

  // The server's record: removed through transaction-service so the ledger
  // says where it went. actorId null: the game side was done above.
  let inDb = 0;
  try {
    const rows = await db.query(
      'SELECT COALESCE(SUM(count), 0) AS n FROM character_inventory WHERE character_id = ? AND base_id = ?',
      [targetChar.characterId, baseId]
    );
    inDb = Number(rows[0] && rows[0].n) || 0;
    if (inDb > 0) {
      await transactionService.removeItem({
        actorId: null, characterId: targetChar.characterId, baseId, count: inDb,
        reason: 'staff_clear_item', module: 'admin'
      });
    }
    await db.query(
      'DELETE FROM character_inventory_pending WHERE character_id = ? AND base_id = ?',
      [targetChar.characterId, baseId]
    );
  } catch (err) {
    console.error(`[admin] clearitem 0x${baseId.toString(16)} for char ${targetChar.characterId}: database step failed:`, err.message);
  }

  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(
    charData?.accountId, targetChar.accountId,
    'staff:clearItem',
    `role=${getRole(actorId)} baseId=0x${baseId.toString(16)} inGame=${inGame} inDb=${inDb}`
  );
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) cleared 0x${baseId.toString(16)} from ${targetActorId.toString(16)}: ${inGame} in game, ${inDb} in database`);
  commands.sendNotification(actorId, `[Staff] Removed 0x${baseId.toString(16)}: ${inGame} from the inventory, ${inDb} from the database.`);
  return true;
}

/**
 * /tp [actorId] - Teleporta para jogador
 * permission: 'teleport'
 */
async function teleportTo(actorId, targetActorId) {
  if (!hasPermission(actorId, 'teleport')) {
    sendDenied(actorId);
    return false;
  }
  if (typeof mp !== 'undefined') {
    const targetPos = mp.get(targetActorId, 'locationalData');
    if (targetPos) {
      mp.set(actorId, 'locationalData', targetPos);
    }
  }
  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(charData?.accountId, null, 'staff:teleport', `role=${getRole(actorId)} target=${targetActorId.toString(16)}`);
  return true;
}


/**
 * Brings a player to the staff member (the reverse of teleportTo). F8 panel,
 * Players tab. Permission: 'teleport' — moving someone to you is the same
 * power as moving yourself to them, and moderators already have that.
 */
async function bringPlayer(actorId, targetActorId) {
  if (!hasPermission(actorId, 'teleport')) {
    sendDenied(actorId);
    return false;
  }
  if (typeof mp !== 'undefined') {
    const myPos = mp.get(actorId, 'locationalData');
    if (myPos) mp.set(targetActorId, 'locationalData', myPos);
  }
  const charData = commands.getActiveCharacterData(actorId);
  const targetData = commands.getActiveCharacterData(targetActorId);
  await auditLog(charData?.accountId, targetData?.accountId, 'staff:bring', `role=${getRole(actorId)} target=${targetActorId.toString(16)}`);
  commands.sendNotification(targetActorId, 'A staff member brought you to them.');
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) brought ${targetActorId.toString(16)}`);
  return true;
}

/**
 * /kick [actorId] [motivo] - Expulsa jogador com motivo e audit
 * permission: 'kick'
 */
async function kickPlayer(actorId, targetActorId, reason) {
  if (!hasPermission(actorId, 'kick')) {
    sendDenied(actorId);
    return false;
  }
  const charData = commands.getActiveCharacterData(actorId);
  const targetData = commands.getActiveCharacterData(targetActorId);
  await auditLog(charData?.accountId, targetData?.accountId, 'staff:kick', `role=${getRole(actorId)} reason=${reason}`);
  commands.sendNotification(targetActorId, `You were kicked: ${reason}`);
  if (typeof mp !== 'undefined') {
    setTimeout(() => {
      // `mp.kick` recebe `userId`, nao FormID; o adaptador converte. Ver
      // docs/research/SKYMP_INTEGRATION_AUDIT.md §6.
      if (typeof mp !== 'undefined') skymp.kick(targetActorId);
    }, 3000);
  }
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) kicked ${targetActorId.toString(16)}: ${reason}`);

  // Notificacao, nao registro: `audit_logs` acima ja e o registro. Nao e
  // `await`ado de proposito — o kick nao pode ficar lento nem falhar porque o
  // Discord esta fora. Ver core/moderation-log.js.
  moderationLog.notify({
    kind: 'kick',
    target: nomeParaLog(targetData, targetActorId),
    moderator: nomeParaLog(charData, actorId),
    reason
  });
  return true;
}

 /**
 * /killcell - Kills every NPC/creature in the staff member's current cell.
 * Permission: 'kill_cell' (staff+).
 *
 * Never touches player characters: anyone with a loaded character
 * (commands.listActiveActorIds) is skipped, staff included.
 *
 * Limitation: SkyMP only exposes actors the server has "neighbors" for
 * (streaming range of the staff member), so this covers what is near them in
 * the same cell, not every actor that exists in a far corner of a big exterior.
 */
async function killcell(actorId) {
  if (!hasPermission(actorId, 'kill_cell')) {
    sendDenied(actorId);
    return false;
  }
  if (typeof mp === 'undefined') return false;

  const cellOf = (l) => (l && (l.cellOrWorldDesc || l.cellOrWorldSpaceId || l.cellId)) || null;
  const myLoc = mp.get(actorId, 'locationalData');
  const myCell = cellOf(myLoc);
  if (!myCell) {
    commands.sendNotification(actorId, '[Staff] Could not read your current cell.');
    return false;
  }

  const players = new Set(commands.listActiveActorIds());
  const neighbors = mp.get(actorId, 'neighbors') || [];
  let killed = 0;
  let failed = 0;

  for (const id of neighbors) {
    if (players.has(id) || id === actorId) continue;           // never kill players
    if (mp.get(id, 'type') !== 'MpActor') continue;            // actors only, not objects
    if (cellOf(mp.get(id, 'locationalData')) !== myCell) continue;
    try {
      // SkyMP has no Actor.Kill; setting isDead kills it on the server and in every game.
      if (mp.get(id, 'isDead')) continue;
      mp.set(id, 'isDead', true);
      killed += 1;
    } catch (err) {
      failed += 1;
      console.error(`[admin] killcell: could not kill ${id.toString(16)}:`, err.message);
    }
  }

  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(
    charData?.accountId, null,
    'staff:killCell',
    `role=${getRole(actorId)} cell=${myCell} killed=${killed} failed=${failed}`
  );
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) cleared a cell: ${killed} killed, ${failed} failed`);

  moderationLog.notify({
    kind: 'killcell',
    target: `cell ${myCell} (${killed} killed)`,
    moderator: nomeParaLog(charData, actorId),
    reason: 'Cell cleared by staff'
  });

  commands.sendNotification(actorId, `[Staff] Killed ${killed} actor(s) in this cell${failed ? ` (${failed} failed)` : ''}.`);
  return true;
}




/**
 * /announce - Sends a server announcement.
 * Permission: 'announce' (staff+).
 *
 * Limitation: SkyMP only exposes actors the server has
 * "neighbors" for (streaming range of the staff member).
 * This covers nearby streamed actors, not every player
 * across the entire server.
 *
 * @param {number} actorId - Staff member's actor ID.
 * @param {string} message - Announcement text.
 */
async function announce(actorId, message) {
  if (!hasPermission(actorId, 'announce')) {
    sendDenied(actorId);
    return;
  }

  const announceService = require('./announce-service');

  const result = await announceService.announce(
    actorId,
    message
  );

  if (!result.ok) return;

  const staffChar = commands.getActiveCharacterData(actorId);

  await auditLog(
    staffChar?.accountId,
    null,
    'staff:announce',
    `role=${getRole(actorId)} recipients=${result.recipients} message=${message.trim()}`
  );

  commands.sendNotification(
    actorId,
    `[Staff] Announcement sent to ${result.recipients} streamed actors.`
  );
}

/**
 * /setgold [actorId] [valor] - Define ouro de um jogador
 * permission: 'set_gold' (nível admin+)
 *
 * ─── Por que isto passou a ser um delta ─────────────────────────────────────
 *
 * A versão anterior fazia `UPDATE characters SET gold = ?` direto — sem
 * transação, sem `SELECT ... FOR UPDATE` e, principalmente, **sem linha em
 * `gold_transactions`**. Era o único caminho de dinheiro do gamemode que
 * escapava do ledger, e é exatamente o padrão que motivou apagar o
 * `economy-service.js` em 06/08/2026 (ver `CONTRIBUTING.md` §3.1 e
 * `PARKED_SERVICES_DECISION.md` §2).
 *
 * O custo não era teórico: `/setgold` é o comando que mais precisa de rastro.
 * Ouro que aparece na conta de um jogador sem nenhum registro de origem é
 * indistinguível de duplicação por bug — e a única pessoa capaz de fazer isso
 * é a staff, que é justamente de quem a auditoria precisa proteger o servidor.
 * O `audit_logs` registrava a intenção do comando; o ledger da economia não
 * registrava nada, então o saldo deixava de fechar com a soma das transações.
 *
 * `transaction-service` só move saldo por delta (é o que permite
 * `gold = gold + ?` sob lock, sem sobrescrever escrita concorrente). Um "set
 * absoluto" vira leitura + delta. A leitura fora da transação é aceitável aqui
 * e em nenhum outro lugar: se o saldo mudar entre o `getGold` e o
 * `addGold`/`removeGold`, o resultado é o valor pedido pela staff com um
 * desvio do tamanho da operação concorrente — e o ledger mostra as duas linhas,
 * então a divergência é visível em vez de silenciosa. Travar a linha por fora
 * exigiria expor a conexão do transaction-service, que é o encapsulamento que
 * mantém esse arquivo como o único lugar que sabe mexer em ouro.
 */
async function setGold(actorId, targetActorId, amount) {
  if (!hasPermission(actorId, 'set_gold')) {
    sendDenied(actorId);
    return false;
  }
  const targetChar = commands.getActiveCharacterData(targetActorId);
  if (!targetChar) return false;

  const alvo = Number(amount);
  if (!Number.isFinite(alvo) || alvo < 0) {
    // `parseInt(parts[1])` no handler devolve NaN pra `/setgold <id>` sem
    // valor. Antes isso virava `SET gold = NaN`, que o MySQL grava como 0 —
    // um erro de digitação zerava o patrimônio do jogador em silêncio.
    commands.sendNotification(actorId, '[Staff] Invalid amount. Usage: /setgold <player#> <amount>');
    return false;
  }

  const transactionService = require('./core/transaction-service');
  const saldoAtual = await transactionService.getGold(targetChar.characterId);
  const delta = alvo - saldoAtual;

  if (delta !== 0) {
    const ok = delta > 0
      ? await transactionService.addGold({
        characterId: targetChar.characterId,
        amount: delta,
        reason: 'staff_setgold',
        module: 'admin'
      })
      : await transactionService.removeGold({
        characterId: targetChar.characterId,
        amount: -delta,
        reason: 'staff_setgold',
        module: 'admin'
      });

    if (!ok) {
      commands.sendNotification(actorId, '[Staff] Could not set the gold. Nothing was changed.');
      return false;
    }
  }

  commands.sendNotification(actorId, `[Staff] Gold set to ${alvo} Septims.`);
  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(
    charData?.accountId, targetChar.accountId,
    'staff:setGold',
    `role=${getRole(actorId)} amount=${alvo} anterior=${saldoAtual} delta=${delta}`
  );
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) set gold=${alvo} (delta ${delta}) for char ${targetChar.characterId}`);
  return true;
}

/** How long after the kick the character is deleted: the disconnect has run by then. */
const PURGE_AFTER_KICK_MS = 8000;
const KICK_AFTER_MS = 3000;

/**
 * Deletes a retired character from the database and its body from the world
 * (core/character-purge.js). Never throws: the retirement already stands.
 */
async function purgeCharacter(characterId) {
  const purge = require('./core/character-purge');
  try {
    const out = await purge.deleteCharacterRow(db, characterId);
    let bodyRemoved = false;
    if (out.actorId && typeof mp !== 'undefined') {
      const active = typeof commands.listActiveActorIds === 'function' ? commands.listActiveActorIds() : [];
      bodyRemoved = purge.removeBody(mp, out.actorId, active);
    }
    console.log(`[admin] character ${characterId} deleted (body ${out.actorId ? `0x${out.actorId.toString(16)} ${bodyRemoved ? 'removed' : 'left'}` : 'none'}${out.unlinked.length ? `, unlinked ${out.unlinked.join(' ')}` : ''})`);
    return { ok: out.deleted, bodyRemoved };
  } catch (err) {
    console.error(`[admin] could not delete character ${characterId}:`, err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * The player of a retired character goes back to the character select
 * (kick), then the character is deleted. Offline: deleted at once.
 */
function removeRetiredCharacter(characterId, onlineActor) {
  if (!onlineActor) return purgeCharacter(characterId);
  if (typeof mp === 'undefined') return Promise.resolve({ ok: false, pending: true });
  setTimeout(() => { if (typeof mp !== 'undefined') skymp.kick(onlineActor); }, KICK_AFTER_MS);
  setTimeout(() => { purgeCharacter(characterId); }, PURGE_AFTER_KICK_MS);
  return Promise.resolve({ ok: true, pending: true });
}

/**
 * /permakill [actorId] [motivo] - Aposenta (soft-delete) um personagem permanentemente.
 * permission: 'retire_character' (nível admin+, nunca moderador — morte permanente
 * exige revisão da staff sênior, não decisão de linha de frente).
 *
 * Nunca faz DELETE — characters.status vira 'retired'. whitelist.js só permite
 * spawn com status='approved', então um personagem retired nunca mais entra em
 * jogo, sem precisar de nenhuma outra mudança. O jogador precisa criar um
 * personagem novo (nova aplicação de whitelist).
 */
async function retireCharacter(actorId, targetActorId, reason) {
  if (!hasPermission(actorId, 'retire_character')) {
    sendDenied(actorId);
    return;
  }
  if (!reason || !reason.trim()) {
    commands.sendNotification(actorId, 'A reason is required: /permakill <player#> <reason>');
    return;
  }

  const targetChar = commands.getActiveCharacterData(targetActorId);
  if (!targetChar) {
    commands.sendNotification(actorId, 'Target not found or character not loaded.');
    return;
  }

  await db.query('UPDATE characters SET status = ? WHERE id = ?', ['retired', targetChar.characterId]);
  // Free the #number for the next character (core/character-numbers.js).
  await require('./core/character-numbers').releaseNumber(db, targetChar.characterId)
    .catch((err) => console.error('[admin] Could not release character number:', err.message));

  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(
    charData?.accountId, targetChar.accountId,
    'staff:retireCharacter',
    `role=${getRole(actorId)} characterId=${targetChar.characterId} reason=${reason}`
  );

  commands.sendNotification(targetActorId, `Your character was permanently retired by staff and will be deleted. Reason: ${reason}`);
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) retired character ${targetChar.characterId}: ${reason}`);

  moderationLog.notify({
    kind: 'permakill',
    target: nomeParaLog(targetChar, targetActorId),
    moderator: nomeParaLog(charData, actorId),
    reason
  });

  // Back to the character select, then the character is deleted.
  removeRetiredCharacter(targetChar.characterId, targetActorId);
}

const MAX_RETIRE_REASON_LENGTH = 500;

/**
 * Retires a character by its database id — online OR offline. Used by the
 * Characters tab of the F8 admin panel, which lists every character, not
 * just the ones in game. Same rules as /permakill (retireCharacter above):
 * permission 'retire_character', a reason is required, never DELETE —
 * status becomes 'retired', the #number is released, audit_logs records it,
 * and the player is kicked if they are online.
 *
 * Differences from retireCharacter, all because the target may be offline:
 *   - the character comes from the database, not the online cache;
 *   - an already retired character is refused (retiring twice would write a
 *     second audit line for something that did not happen);
 *   - the UPDATE is conditional on the status, so two staff members clicking
 *     at once produce one retirement, not two.
 *
 * @returns {Promise<{ok: true, wasOnline: boolean, name: string} | {ok: false, error: string}>}
 */
async function retireCharacterById(actorId, characterId, reason) {
  if (!hasPermission(actorId, 'retire_character')) {
    sendDenied(actorId);
    return { ok: false, error: 'Permission denied.' };
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, MAX_RETIRE_REASON_LENGTH) : '';
  if (!cleanReason) {
    return { ok: false, error: 'A reason is required.' };
  }
  const id = Number(characterId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return { ok: false, error: 'Invalid character.' };
  }

  const rows = await db.query(
    'SELECT id, account_id, first_name, last_name, status, char_number FROM characters WHERE id = ? LIMIT 1',
    [id]
  );
  const target = rows && rows[0];
  if (!target) return { ok: false, error: 'Character not found.' };
  // An old retired row (from before retiring deleted) is deleted now.
  if (target.status !== 'retired') {
    const res = await db.query(
      "UPDATE characters SET status = ? WHERE id = ? AND status <> 'retired'",
      ['retired', id]
    );
    if (res && res.affectedRows === 0) {
      return { ok: false, error: 'That character is already retired.' };
    }
  }
  await require('./core/character-numbers').releaseNumber(db, id)
    .catch((err) => console.error('[admin] Could not release character number:', err.message));

  const onlineActor = typeof commands.getActiveActorByCharacterId === 'function'
    ? commands.getActiveActorByCharacterId(id)
    : null;
  const name = `${target.first_name || ''} ${target.last_name || ''}`.trim() || `character ${id}`;
  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(
    charData?.accountId, target.account_id,
    'staff:retireCharacter',
    `role=${getRole(actorId)} characterId=${id} number=${target.char_number ?? '-'} online=${onlineActor ? 'yes' : 'no'} via=f8 reason=${cleanReason}`
  );
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) retired character ${id} (${name}, ${onlineActor ? 'online' : 'offline'}): ${cleanReason}`);

  moderationLog.notify({
    kind: 'permakill',
    target: onlineActor ? nomeParaLog(commands.getActiveCharacterData(onlineActor), onlineActor) : `${name} (character ${id}, offline)`,
    moderator: nomeParaLog(charData, actorId),
    reason: cleanReason
  });

  if (onlineActor) {
    commands.sendNotification(onlineActor, `Your character was permanently retired by staff and will be deleted. Reason: ${cleanReason}`);
  }
  // Online: back to the character select first, then deleted. Offline: now.
  await removeRetiredCharacter(id, onlineActor);
  return { ok: true, wasOnline: Boolean(onlineActor), name };
}

const WIPE_AFTER_KICK_MS = 8000;

/**
 * /wipecharacters CONFIRM — a fresh start: everyone online is sent back to
 * the character select, then every character is deleted (with everything
 * tied to it) and every player body is removed from the world. Accounts,
 * staff ranks and the whitelist stay. permission: 'manage_staff' (Founder).
 */
async function wipeCharacters(actorId, confirm) {
  if (!hasPermission(actorId, 'manage_staff')) {
    sendDenied(actorId);
    return { ok: false, error: 'Permission denied.' };
  }
  if (String(confirm || '').trim() !== 'CONFIRM') {
    commands.sendNotification(actorId, '[Staff] This deletes EVERY character and body. Type /wipecharacters CONFIRM to do it.');
    return { ok: false, error: 'Not confirmed.' };
  }
  const charData = commands.getActiveCharacterData(actorId);
  const count = await db.query('SELECT COUNT(*) AS n FROM characters');
  const total = Number(count && count[0] && count[0].n) || 0;
  await auditLog(charData?.accountId, null, 'staff:wipeCharacters', `role=${getRole(actorId)} characters=${total}`);
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) wipes all ${total} characters`);

  const online = typeof commands.listActiveActorIds === 'function' ? commands.listActiveActorIds() : [];
  for (const id of online) {
    commands.sendNotification(id, 'The server is starting fresh: every character is being deleted. Reconnect in a minute to make a new one.');
  }
  if (typeof mp === 'undefined') return { ok: true, pending: true, total };
  setTimeout(() => {
    for (const id of online) {
      try { skymp.kick(id); } catch (err) { console.error('[admin] wipe: kick failed:', err.message); }
    }
  }, KICK_AFTER_MS);
  setTimeout(() => {
    runWipe().catch((err) => console.error('[admin] wipe failed:', err.message));
  }, WIPE_AFTER_KICK_MS);
  return { ok: true, pending: true, total };
}

/** The deleting half of /wipecharacters, once everyone is off. */
async function runWipe() {
  const purge = require('./core/character-purge');
  const rows = await db.query('SELECT id FROM characters');
  let deleted = 0;
  let failed = 0;
  for (const row of rows || []) {
    try {
      const out = await purge.deleteCharacterRow(db, Number(row.id));
      if (out.deleted) deleted++; else failed++;
    } catch (err) {
      failed++;
      console.error(`[admin] wipe: character ${row.id} not deleted:`, err.message);
    }
  }
  // Every account's bodies, the ones characters were played in included.
  const accounts = await db.query('SELECT id FROM accounts');
  const active = new Set((typeof commands.listActiveActorIds === 'function' ? commands.listActiveActorIds() : []).map((a) => a >>> 0));
  let bodies = 0;
  for (const acc of accounts || []) {
    let actors = [];
    try { actors = mp.getActorsByProfileId(Number(acc.id)) || []; } catch { actors = []; }
    for (const a of actors) {
      if (purge.removeBody(mp, a >>> 0, [...active])) bodies++;
    }
  }
  console.log(`[admin] wipe done: ${deleted} characters deleted, ${failed} failed, ${bodies} bodies removed`);
  return { deleted, failed, bodies };
}

/**
 * /purgeretired — deletes every character still marked retired (from before
 * retiring deleted them, or a death that retired one), with their bodies.
 * permission: 'manage_staff' (Founder): it cannot be undone.
 */
async function purgeRetired(actorId) {
  if (!hasPermission(actorId, 'manage_staff')) {
    sendDenied(actorId);
    return { ok: false, error: 'Permission denied.' };
  }
  const rows = await db.query("SELECT id FROM characters WHERE status = 'retired'");
  let deleted = 0;
  let failed = 0;
  for (const row of rows || []) {
    const id = Number(row.id);
    if (typeof commands.getActiveActorByCharacterId === 'function' && commands.getActiveActorByCharacterId(id)) continue;
    const out = await purgeCharacter(id);
    if (out.ok) deleted++; else failed++;
  }
  const charData = commands.getActiveCharacterData(actorId);
  await auditLog(charData?.accountId, null, 'staff:purgeRetired', `role=${getRole(actorId)} deleted=${deleted} failed=${failed}`);
  commands.sendNotification(actorId, `[Staff] Deleted ${deleted} retired character(s)${failed ? `; ${failed} could not be deleted (see the server log)` : ''}.`);
  return { ok: true, deleted, failed };
}

/**
 * /revealidentity [actorId] - Revela à staff o nome real de um personagem.
 * permission: 'reveal_identity' (admin+, ver ROLE_PERMISSIONS no topo).
 *
 * ─── Por que é um comando, e não "staff sempre vê o nome real" ──────────────
 *
 * O `NAMETAG_IDENTITY_SYSTEM.md` listava a regra 2 como *"Staff futura: nome
 * real, com permissao auditada"*, e a leitura passiva dessa frase — um terceiro
 * ramo dentro de `getDisplayName()` que devolve o nome real quando o observador
 * é staff — é o desenho errado por quatro motivos, em ordem de peso:
 *
 * 1. **Estado não se audita, só o uso dele.** A própria regra pede "auditada".
 *    Um ramo passivo não tem evento: ninguém consegue responder *quem* furou o
 *    anonimato de *quem* e *quando*, que é exatamente a pergunta de uma
 *    arbitragem contestada. Um comando tem ator, alvo e carimbo de tempo.
 *
 * 2. **Acoplaria a autoridade sobre o nome ao cache de staff.**
 *    `getDisplayName(observador, alvo)` trabalha com PERSONAGENS; o cargo de
 *    staff vive em `staffCache`, chaveado por `actorId`. Um ramo lá dentro
 *    obrigaria o `identity-service` a importar o `admin-service` e a receber um
 *    actorId que ele hoje não precisa — e o efeito apareceria, invisível, em
 *    todos os chamadores de uma vez: chat local, aba Social do painel, e a
 *    nametag da Tarefa 2. É a forma de defeito que a
 *    `PARKED_SERVICES_DECISION.md` §7.1 usou para apagar o `disguise-service`,
 *    aplicada por dentro em vez de por fora.
 *
 * 3. **A staff também joga.** Nome real passivo em todo lugar estraga
 *    permanentemente a cena do personagem de quem é staff — custo contínuo,
 *    pago por todo mundo o tempo todo, para atender um caso raro.
 *
 * 4. **Revelar é raro por desenho.** Se virar rotina, o problema é outro.
 *
 * O preço da escolha, dito por inteiro: investigar custa um comando por pessoa,
 * e a staff precisa do `actorId` em mãos. É atrito real e é aceito — desmascarar
 * deve doer um pouco.
 *
 * ─── O que este comando deliberadamente NÃO faz ─────────────────────────────
 *
 * **Não escreve em `character_known_identities`.** Aquela tabela é conhecimento
 * IC — o que o PERSONAGEM sabe. Uma revelação de staff é OOC, feita pela pessoa
 * que administra, e gravá-la ali faria o personagem da staff passar a chamar o
 * alvo pelo nome real no chat local para sempre, sem que ninguém tivesse
 * apresentado nada a ninguém. Isso transformaria a ferramenta de investigação
 * numa máquina de metagaming com rastro de aparência legítima. A revelação é
 * pontual: uma notificação privada, uma linha de auditoria, e acabou.
 *
 * **Não mexe em `getDisplayName()`.** A escada de exibição continua com os
 * degraus que tinha (você mesmo / conhecido / `Desconhecido`), e continua sendo
 * o caminho padrão de todo mundo — inclusive da staff. Isso importa para além
 * desta rodada: a §7.1 já decidiu que o disfarce, quando voltar, entra como
 * **degrau** naquela função. Um ramo de staff enfiado lá dentro agora obrigaria
 * quem construir o disfarce a negociar com ele.
 *
 * ─── O bug que o `/revealid` antigo tinha, e que este teste cobre ───────────
 *
 * O `disguise-service.staffReveal` (apagado em 06/08/2026) montava a mensagem
 * com `commands.getActiveCharacterData(actorId)` — a PRÓPRIA STAFF — usando o
 * `targetActorId` só para achar o disfarce. O comando respondia *"X é na
 * verdade <nome de quem digitou>"*. Aqui todo dado da resposta e da auditoria
 * sai de `targetChar`; o `actorId` só serve para autorizar, auditar e receber a
 * notificação. Há teste de mutação para isso.
 */
async function revealIdentity(actorId, targetActorId) {
  if (!hasPermission(actorId, 'reveal_identity')) {
    sendDenied(actorId);
    return;
  }

  const targetChar = commands.getActiveCharacterData(targetActorId);
  if (!targetChar) {
    commands.sendNotification(actorId, '[Staff] Target not found or character not loaded.');
    return;
  }

  const staffChar = commands.getActiveCharacterData(actorId);

  // O nome real vem do identity-service, que continua sendo a única autoridade
  // sobre o que é o nome de um personagem. Este arquivo decide QUEM pode ver;
  // ele decide O QUE se vê. Concatenar first/last aqui criaria uma segunda
  // resposta para a mesma pergunta, que é a §7.1 de novo.
  const realName = identity.getCharacterFullName(targetChar);

  // A auditoria vem ANTES da notificação de propósito: se o banco cair, o certo
  // é a staff não receber o nome, e não receber o nome sem rastro. É a mesma
  // ordem que `auditIdentityEvent` já não garante sozinha (ela engole o erro e
  // cai para o console), mas a intenção fica declarada aqui e o teste de
  // mutação reprova quem inverter.
  await identity.auditIdentityEvent(
    staffChar?.accountId,
    targetChar.accountId,
    'identity:staff_reveal',
    `role=${getRole(actorId)} targetCharacterId=${targetChar.characterId} targetActorId=0x${targetActorId.toString(16)}`
  );

  commands.sendNotification(
    actorId,
    `[Staff] ${typeof commands.formatCharacterNumber === 'function' ? commands.formatCharacterNumber(targetActorId) : `0x${targetActorId.toString(16)}`} is ${realName} (character ${targetChar.characterId}). Reveal recorded.`
  );
  console.log(`[admin] ${actorId.toString(16)} (${getRole(actorId)}) revelou identidade de ${targetActorId.toString(16)} (char ${targetChar.characterId})`);
}

/**
 * Nome legivel para o log de moderacao.
 *
 * O `actorId` em hexadecimal vai junto de proposito: e o que a staff digita nos
 * comandos, entao uma linha no Discord que traz so o nome obriga a procurar o
 * id de novo pra agir em cima dela.
 */
function nomeParaLog(charData, actorId) {
  const id = `0x${actorId.toString(16)}`;
  if (!charData) return id;
  const nome = `${charData.firstName || ''} ${charData.lastName || ''}`.trim();
  return nome ? `${nome} (${id})` : id;
}

function sendDenied(actorId) {
  commands.sendNotification(actorId, '[Staff] Permission denied.');
}

module.exports = {
  purgeRetired,
  wipeCharacters,
  _runWipe: runWipe,
  STAFF_ROLE_ORDER,
  ROLE_NAMES,
  ROLE_PERMISSIONS,
  registerStaffRole,
  removeStaffRole,
  hasPermission,
  getRole,
  auditLog,
  playAnimation,
  giveItemAdmin,
  clearItemAdmin,
  teleportTo,
  bringPlayer,
  kickPlayer,
  setGold,
  retireCharacter,
  retireCharacterById,
  revealIdentity,
  killcell,
  announce
};
