const db = require('./database');
const commands = require('./commands');
const inventoryService = require('./inventory-service');
const adminService = require('./admin-service');
const characterState = require('./core/character-state');
const serverOptions = require('./core/server-options');
const transactionService = require('./core/transaction-service');
const economyPhysicalSync = require('./core/economy-physical-sync');
const characterNumbers = require('./core/character-numbers');
const roster = require('./core/character-roster');
const { actorRef, baseRef } = require('./core/papyrus');
/** Lazy: character-select-service requires this module for enterWorld. */
function characterSelect() {
  try {
    return require('./character-select-service');
  } catch (err) {
    console.error('[whitelist] character select unavailable:', err.message);
    return null;
  }
}
// NOTA: nenhum módulo PARKED é importado aqui. Eles são inicializados
// exclusivamente pelo module-registry quando a flag ENABLE_* correspondente
// está ligada — importar direto no boot os faria rodar sem passar pelo registry.

/**
 * WHITELIST_REQUIRED=false opens the server: anyone the launcher lets in plays,
 * and a first login creates their character. Anything but an explicit "false"
 * keeps the whitelist on.
 */
function whitelistRequired() {
  return String(process.env.WHITELIST_REQUIRED || '').trim().toLowerCase() !== 'false';
}

/** Last name a character created on first login carries until the player picks one (/rpname). */
const UNNAMED = commands.UNNAMED_LAST_NAME || 'Unnamed';

/** First name for a new character: the player's Discord name, cleaned to letters. */
async function newcomerFirstName(accountId) {
  try {
    const rows = await db.query('SELECT username FROM discord_identities WHERE account_id = ? LIMIT 1', [accountId]);
    const clean = String((rows[0] && rows[0].username) || '').replace(/[^A-Za-z' -]/g, '').trim().slice(0, 32);
    if (clean) return clean.charAt(0).toUpperCase() + clean.slice(1);
  } catch (err) {
    console.error('[whitelist] Could not read the Discord name:', err.message);
  }
  return `Traveler ${accountId}`;
}

/** Applicants (Discord role) may play without a whitelist, in Bruma only (borders-service.js). */
async function isApplicant(accountId) {
  try {
    const rows = await db.query("SELECT role FROM account_member_roles WHERE account_id = ? AND role = 'applicant' LIMIT 1", [accountId]);
    return rows.length > 0;
  } catch (err) {
    console.error('[whitelist] Could not read the applicant role:', err.message);
    return false;
  }
}

/** True when the account has never had a character (any status). */
async function hasNoCharacters(accountId) {
  const rows = await db.query('SELECT COUNT(*) AS n FROM characters WHERE account_id = ?', [accountId]);
  return Number(rows[0] && rows[0].n) === 0;
}

function allowLocalAutoWhitelist(profileId) {
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.ALLOW_LOCAL_AUTOWHITELIST !== 'true') return false;
  return profileId === 1 || profileId === 2;
}

// In online mode, SkyMP gets `profileId` from `user.id` in the Master API.
// Our Master API deliberately returns `accounts.id`; it is not a Discord ID.
function accountIdFromProfileId(profileId) {
  const accountId = Number(profileId);
  return Number.isSafeInteger(accountId) && accountId > 0 ? accountId : null;
}

/**
 * Grants the starting gold (`economy.startingGold`) exactly once per character.
 *
 * The "only once" guarantee comes from the UNIQUE `idempotency_key` of
 * `gold_transactions`: the key is derived from the characterId, so the second
 * attempt is ignored by `transaction-service` itself. Without that, the gold
 * would be granted on every login and become an infinite source of money —
 * exactly the kind of thing the server-authoritative economy exists to
 * prevent.
 *
 * Characters created through the panel (`apps/web`) are born with the DB default;
 * it is here, on the first spawn, that the gameplay option is applied.
 */
async function grantStartingGold(characterId) {
  const startingGold = serverOptions.get('economy.startingGold');
  if (startingGold <= 0) return;

  try {
    await transactionService.addGold({
      characterId,
      amount: startingGold,
      reason: 'starting_gold',
      module: 'whitelist',
      idempotencyKey: `starting_gold:${characterId}`
    });
  } catch (err) {
    // Does not block the spawn: joining without the starting gold is a small problem
    // compared to not being able to join.
    console.error(`[whitelist] Failed to grant starting gold to ${characterId}:`, err.message);
  }
}

/**
 * What a new character starts with, given once per character on the first
 * spawn (each item has its own idempotency key, so a failed grant is retried
 * on the next login and a granted one is never given again). Clothes are
 * put on. The 100 septims are `economy.startingGold`. Characters made
 * before the kit (STARTER_KIT_SINCE) are left as they are.
 */
const STARTER_KIT_SINCE = Date.UTC(2026, 11, 11);
const STARTER_KIT = [
  { baseId: 0x209a6, count: 1, equip: true },  // Farm Clothes
  { baseId: 0x209a5, count: 1, equip: true },  // Boots
  { baseId: 0x65c97, count: 20 },              // Bread
  { baseId: 0x34c5e, count: 20 }               // Ale
];

/** true: a new character does not keep Skyrim's iron armor kit. */
const REMOVE_IRON_ARMOR = true;

/**
 * Skyrim's own Player record carries iron armor, weapons, a shield, arrows,
 * potions and 140 gold, and SkyMP hands them to every new body. A new
 * character starts with the kit below and nothing else.
 */
function clearStockItems(actorId) {
  if (typeof mp === 'undefined') return;
  try {
    mp.set(actorId, 'inventory', { entries: [] });
  } catch (err) {
    console.error(`[whitelist] Could not clear the stock items of ${actorId.toString(16)}:`, err.message);
  }
}

async function grantStarterKit(actorId, characterId) {
  const keyOf = (item) => `starter_kit:${characterId}:${item.baseId.toString(16)}`;
  let done;
  try {
    const made = await db.query('SELECT created_at FROM characters WHERE id = ?', [characterId]);
    const at = made[0] && made[0].created_at ? new Date(made[0].created_at).getTime() : NaN;
    if (!(at >= STARTER_KIT_SINCE)) return;
    const rows = await db.query(
      `SELECT idempotency_key FROM inventory_transactions WHERE idempotency_key IN (${STARTER_KIT.map(() => '?').join(', ')})`,
      STARTER_KIT.map(keyOf)
    );
    done = new Set(rows.map((r) => r.idempotency_key));
  } catch (err) {
    console.error(`[whitelist] Starter kit check failed for ${characterId}:`, err.message);
    return;
  }
  if (REMOVE_IRON_ARMOR && !done.size) clearStockItems(actorId);
  for (const item of STARTER_KIT) {
    if (done.has(keyOf(item))) continue;
    try {
      const given = await transactionService.giveItem({
        actorId,
        characterId,
        baseId: item.baseId,
        count: item.count,
        reason: 'starter_kit',
        module: 'whitelist',
        idempotencyKey: keyOf(item)
      });
      if (given && item.equip && typeof mp !== 'undefined') {
        mp.callPapyrusFunction('method', 'Actor', 'EquipItem', actorRef(actorId), [baseRef(item.baseId), false, true]);
      }
    } catch (err) {
      console.error(`[whitelist] Starter kit item 0x${item.baseId.toString(16)} failed for ${characterId}:`, err.message);
    }
  }
}

/**
 * Derives the soul and delivers the first sign (`SOUL_AFFINITY.md` §II.1).
 *
 * It is here and not in the module's `initialize()` because the sign belongs to the **first
 * spawn**, not to server boot: "every character receives the first sign in the
 * first session" solves an RP server's deadliest problem, which is not
 * balancing — it is the first hour being empty.
 *
 * The require is lazy and behind `isEnabled`, for the same reason as the note at the
 * top of this file: importing at the top would make the module load even with
 * `ENABLE_SOUL_SERVICE` off, and `soul-service` throws at boot when
 * `SOUL_SECRET` is missing. With the flag off nothing here runs, not even the require.
 *
 * Does not block the spawn — same choice as the starting gold: joining without the sign is a
 * small problem compared to not being able to join.
 */
async function revelarPrimeiroSinal(characterId) {
  const moduleRegistry = require('./core/module-registry');
  if (!moduleRegistry.isEnabled('soul')) return;

  try {
    await require('./soul-service').onFirstSpawn(characterId);
  } catch (err) {
    console.error(`[whitelist] Failed to reveal the first sign for ${characterId}:`, err.message);
  }
  // Scars others see in the look prompt, read from memory there.
  require('./soul-service').loadScars(characterId)
    .catch(err => console.error(`[whitelist] Failed to load scars for ${characterId}:`, err.message));
}

async function checkWhitelist(userId, profileId, actorId) {
  try {
    console.log(`[whitelist] Running check for User:${userId}, Profile:${profileId}, Actor:${actorId.toString(16)}`);

    // 1. In online mode, profileId is the account id resolved by the Master API.
    // Never resolve it through discord_identities: that confuses two namespaces.
    const accountId = accountIdFromProfileId(profileId);
    if (!accountId) {
      console.log(`[whitelist] Invalid account profileId: ${profileId}. Kicking user ${userId}...`);
      if (typeof mp !== 'undefined') mp.kick(userId);
      return false;
    }

    let accountRows = await db.query(
      `SELECT a.id, a.status, a.vip_level 
       FROM accounts a
       WHERE a.id = ?`,
      [accountId]
    );

    let account = null;
    if (accountRows.length === 0) {
      if (!allowLocalAutoWhitelist(profileId)) {
        console.log(`[whitelist] Account not found for profileId: ${profileId}. Kicking user ${userId}...`);
        if (typeof mp !== 'undefined') mp.kick(userId);
        return false;
      }
      console.log(`[whitelist] Account not found for profileId: ${profileId}. Auto-registering local account...`);
      // Local lab only. NEVER in production.
      await db.query(`INSERT INTO accounts (id, status) VALUES (?, 'active')`, [accountId]);
      await db.query(
        `INSERT INTO discord_identities (discord_id, account_id, username) VALUES (?, ?, ?)`,
        [profileId.toString(), accountId, `Player_${profileId}`]
      );
      account = { id: accountId, status: 'active', vip_level: 0 };
    } else {
      account = accountRows[0];
    }

    // 2. Check that the account is active
    if (account.status !== 'active') {
      console.log(`[whitelist] Account ${account.id} is NOT active (status: ${account.status}). Kicking user ${userId}...`);
      if (typeof mp !== 'undefined') mp.kick(userId);
      return false;
    }

    // 3. Check Whitelist approval
    let wlRows = await db.query(
      `SELECT status FROM whitelist_applications WHERE account_id = ? AND status = 'approved'`,
      [account.id]
    );

    if (wlRows.length === 0 && whitelistRequired() && !(await isApplicant(account.id))) {
      if (allowLocalAutoWhitelist(profileId)) {
        console.log(`[whitelist] Auto-approving whitelist application for profileId ${profileId}...`);
        await db.query(
          `INSERT INTO whitelist_applications (account_id, status, reviewer_notes) VALUES (?, 'approved', 'Auto-approved for local test')`,
          [account.id]
        );
      } else {
        console.log(`[whitelist] User ${userId} (profileId: ${profileId}) has no approved Whitelist. Kicking...`);
        if (typeof mp !== 'undefined') mp.kick(userId);
        return false;
      }
    }

    // 4. The account's approved characters. With any, the player picks one on
    // the character select screen (character-select-service.js), which then
    // calls enterWorld. With none, the first one is made here as before.
    let charRows = await db.query(
      `SELECT * FROM characters WHERE account_id = ? AND status = 'approved' ORDER BY id`,
      [account.id]
    );

    let character = null;
    let madeFirstCharacter = false;
    if (charRows.length === 0) {
      if (allowLocalAutoWhitelist(profileId)) {
        const firstName = profileId === 2 ? 'Jarl' : 'Jon';
        const lastName = profileId === 2 ? 'Balgruuf' : 'Battleborn';
        console.log(`[whitelist] Auto-creating approved character: ${firstName} ${lastName}...`);
        const insertChar = await db.query(
          `INSERT INTO characters (account_id, first_name, last_name, status, pos_x, pos_y, pos_z, angle_z, cell_id) 
           VALUES (?, ?, ?, 'approved', 18313, -10665, -4570, 11, '3c:Skyrim.esm')`,
          [account.id, firstName, lastName]
        );
        character = {
          id: insertChar.insertId,
          first_name: firstName,
          last_name: lastName,
          pos_x: 18313,
          pos_y: -10665,
          pos_z: -4570,
          angle_z: 11,
          cell_id: '3c:Skyrim.esm'
        };
      } else if (!whitelistRequired() || await hasNoCharacters(account.id)) {
        // Whitelist off, or whitelisted with no character at all (by Discord
        // role, without a character sheet): the first login makes one. A
        // retired character still needs a new application.
        const firstName = await newcomerFirstName(account.id);
        console.log(`[whitelist] Creating ${firstName}'s first character...`);
        const insertChar = await db.query(
          `INSERT INTO characters (account_id, first_name, last_name, status) VALUES (?, ?, ?, 'approved')`,
          [account.id, firstName, UNNAMED]
        );
        madeFirstCharacter = true;
        const created = await db.query('SELECT * FROM characters WHERE id = ?', [insertChar.insertId]);
        character = created[0] || { id: insertChar.insertId, first_name: firstName, last_name: UNNAMED };
        if (typeof mp !== 'undefined') {
          setTimeout(() => {
            try {
              commands.sendNotification(actorId, 'Welcome to OATHBOUND. Name your character with /rpname <Name>.');
            } catch (_) { /* the player left */ }
          }, 15000);
        }
      } else {
        console.log(`[whitelist] User ${userId} has no approved characters. Kicking...`);
        if (typeof mp !== 'undefined') mp.kick(userId);
        return false;
      }
    } else {
      const select = characterSelect();
      // An account with characters never starts in the race menu. A body
      // whose race menu was opened and never finished keeps that flag saved,
      // and every fresh login on it (a reconnect after a restart) opened the
      // race menu before the select screen.
      if (typeof mp !== 'undefined' && typeof mp.setRaceMenuOpen === 'function') {
        try { mp.setRaceMenuOpen(actorId, false); } catch (err) {
          console.error(`[whitelist] Could not clear the race menu flag on ${actorId.toString(16)}:`, err.message);
        }
      }
      // This body is on screen until the picked one takes over.
      require('./staff-disguise-service').clearStale(actorId);
      // The spawned body is in the world under the select screen: a character
      // that logged out dead or downed must be up before the client loads it,
      // or Skyrim's death fade leaves the player on a black screen.
      const owner = charRows.find((c) => c.actor_id && (Number(c.actor_id) >>> 0) === (actorId >>> 0)) || charRows[0];
      await reviveBeforeSpawn(actorId, owner.id);
      // The select screen sits over this body, and the client loads wherever
      // it stands: it must be somewhere real, not a stale world-file cell.
      try {
        placeAtSavedLocation(actorId, owner);
      } catch (err) {
        console.error(`[whitelist] Could not place actor ${actorId.toString(16)} before the character select:`, err.message);
      }
      // Picked on Skyrim's main menu before Connect: straight into the world.
      let pickedId = null;
      try {
        pickedId = await roster.recentMenuPick(db, account.id);
      } catch (err) {
        console.error(`[whitelist] Could not read the main-menu pick for account ${account.id}:`, err.message);
      }
      if (pickedId && select && typeof select.enterPicked === 'function') {
        try {
          if (await select.enterPicked({ userId, actorId, accountId: account.id, profileId, characterId: pickedId })) {
            console.log(`[whitelist] Account ${account.id} passed; playing character ${pickedId}, picked on the main menu`);
            return true;
          }
        } catch (err) {
          console.error(`[whitelist] Could not play character ${pickedId} picked on the main menu:`, err.message);
        }
      }
      if (select && select.open({ userId, actorId, accountId: account.id, profileId })) {
        console.log(`[whitelist] Account ${account.id} passed; character select opened for user ${userId}`);
        return true;
      }
      character = charRows[charRows.length - 1];
    }

    // A first character becomes the actor SkyMP spawned for this account.
    const selectService = characterSelect();
    if (selectService && typeof mp !== 'undefined') await selectService.claimActor(character.id, actorId);
    // A new first character shapes that body in the race menu: it can be one a
    // character deleted from the database left behind, look and all.
    if (madeFirstCharacter && typeof mp !== 'undefined') {
      try { require('./race-menu-service').open(actorId); } catch (_) { /* logged there */ }
      try { mp.setRaceMenuOpen(actorId, true); } catch (err) {
        console.error(`[whitelist] Could not open the race menu for actor ${actorId.toString(16)}:`, err.message);
      }
    }

    return enterWorld(userId, actorId, character, account.id, profileId);
  } catch (err) {
    console.error(`[whitelist] Exception checking whitelist for user ${userId}:`, err);
    if (typeof mp !== 'undefined') mp.kick(userId);
    return false;
  }
}

/**
 * Clears a death or downed state the character came back with (a restart or
 * a disconnect while down) on the actor about to be shown. Never blocks login.
 * @returns {Promise<boolean>} true when something was revived
 */
async function reviveBeforeSpawn(actorId, characterId) {
  if (!characterId || !require('./core/module-registry').isEnabled('death')) return false;
  try {
    await characterState.initialize(characterId);
    return require('./death-service').recoverOnLogin(actorId, characterId);
  } catch (err) {
    console.error(`[whitelist] Could not clear a leftover death for ${characterId}:`, err.message);
    return false;
  }
}

/**
 * Moves `actorId` to the character's saved location, unless it is already
 * there. SkyMP spawns an actor wherever its world file last had it, which can
 * be a cell that does not exist (an old '162e2' row): a client loaded there
 * sees only black. Run before the client is shown the actor.
 * @returns {boolean} false when the character has no usable location
 */
function placeAtSavedLocation(actorId, character) {
  if (typeof mp === 'undefined' || !actorId || !character) return false;
  const positionPersistence = require('./core/position-persistence');
  // cell_id must reach SkyMP as "id:plugin": a bare '0x162e2' is read as a
  // nonexistent server-generated cell and freezes the actor there
  // (see core/position-persistence.js).
  const locData = positionPersistence.loginLocation(character,
    typeof mp.getDescFromId === 'function' ? (id) => mp.getDescFromId(id) : null,
    positionPersistence.cellCheckerFor(mp));

  let current = null;
  try { current = mp.get(actorId, 'locationalData'); } catch { /* not spawned yet */ }
  if (current) {
    console.log(`[whitelist] Actor ${actorId.toString(16)} spawned at pos=[${(current.pos || []).map((v) => Math.round(v)).join(', ')}] cell=${current.cellOrWorldDesc}`);
  }
  if (!locData) {
    console.error(`[whitelist] Character ${character.id} has no usable saved location (pos=[${character.pos_x}, ${character.pos_y}, ${character.pos_z}] cell=${character.cell_id}); leaving the actor where SkyMP placed it.`);
    return false;
  }
  if (positionPersistence.alreadyAt(current, locData)) {
    console.log(`[whitelist] Actor ${actorId.toString(16)} already at its db location; no teleport.`);
    return true;
  }
  console.log(`[whitelist] Moving actor ${actorId.toString(16)} to db location: pos=[${locData.pos.join(', ')}] cell=${locData.cellOrWorldDesc} (stored: ${character.cell_id})`);
  mp.set(actorId, 'locationalData', locData);
  return true;
}

/**
 * Puts a chosen character into the world on `actorId` (the actor that now
 * belongs to the user): registers it, loads its state, moves it to where it
 * logged out and syncs its inventory. Called on first login above and by the
 * character select screen.
 * @returns {Promise<boolean>}
 */
async function enterWorld(userId, actorId, character, accountId, profileId) {
  try {
    console.log(`[whitelist] Entering the world as ${character.first_name} ${character.last_name} (character ${character.id}, actor ${actorId.toString(16)})`);

    // The played body must be enabled: one left disabled by an earlier
    // character switch shows the player nothing but black.
    if (typeof mp !== 'undefined' && typeof mp.setEnabled === 'function') {
      try { mp.setEnabled(actorId, true); } catch (err) {
        console.error(`[whitelist] Could not enable actor ${actorId.toString(16)}:`, err.message);
      }
    }

    // A hide flag left on by a staff disguise or /staffinvis.
    require('./staff-disguise-service').clearStale(actorId);

    // Register in the commands' memory cache
    commands.registerActiveCharacter(actorId, character, accountId, profileId);

    // Character number (#1..#5000) used by chat commands instead of the actorId.
    // A failure here must not block the login: commands still accept 0x actorIds.
    try {
      const charNumber = await characterNumbers.ensureNumber(db, character.id, character.char_number);
      commands.setCharacterNumber(actorId, charNumber);
      if (charNumber) {
        setTimeout(() => commands.sendNotification(actorId, `Your character number is #${charNumber}. Others use it in commands (e.g. /trade ${charNumber}).`), 8000);
      } else {
        console.error(`[whitelist] No free character number for character ${character.id} (all ${characterNumbers.MAX_CHARACTER_NUMBER} in use)`);
      }
    } catch (err) {
      console.error(`[whitelist] Could not assign a character number to character ${character.id}:`, err.message);
    }

    // Registrar cargo de staff (carregado de staff_roles, não de vip_level)
    await adminService.registerStaffRole(actorId, accountId);
    
    // Initialize the state machine (loads IMPRISONED/RESTRAINED from the DB)
    await characterState.initialize(character.id);

    // Came back dead or downed from before a restart/disconnect: revive before
    // the client spawns, or it lands in Skyrim's locked black death screen.
    await reviveBeforeSpawn(actorId, character.id);

    await grantStartingGold(character.id);
    await grantStarterKit(actorId, character.id);
    await revelarPrimeiroSinal(character.id);

    // Inventory gold and characters.gold are the same money from here on
    // (core/economy-physical-sync.js). After grantStartingGold, so starting
    // gold reaches the inventory. Never blocks login.
    economyPhysicalSync.reconcileOnLogin(actorId, character.id).catch((err) => {
      console.error(`[whitelist] Gold sync failed for character ${character.id}:`, err.message);
    });

    // Survival needs carry over from the last session (survival-service.js).
    if (require('./core/module-registry').isEnabled('survival')) {
      require('./survival-service').onLogin(actorId, character.id).catch((err) => {
        console.error(`[whitelist] Survival needs failed to load for character ${character.id}:`, err.message);
      });
    }

    // 5. Atualizar posição do jogador in-game a partir do banco de dados
    if (typeof mp !== 'undefined' && actorId) {
      // A new character starts in the Hall of Order (tutorial-service.js).
      try {
        character = await require('./tutorial-service').prepareLogin(character);
      } catch (err) {
        console.error(`[whitelist] Could not check the Hall of Order for character ${character.id}:`, err.message);
      }
      try {
        placeAtSavedLocation(actorId, character);
        // From here on the actor stands where it logged out, so its position
        // may be saved.
        require('./core/position-persistence').getInstance().markRestored(actorId);
        try { require('./god-mode-service').syncFlag(actorId); } catch (err) {
          console.error('[whitelist] Could not reset the god mode flag:', err.message);
        }
        try { require('./fly-service').syncFlag(actorId); } catch (err) {
          console.error('[whitelist] Could not reset the flight flag:', err.message);
        }
        mp.set(actorId, 'browserVisible', true);
        mp.set(actorId, 'browserFocused', false);
        // The select screen's own close went to the account's first actor; when
        // the player picked another character the client had already left it,
        // the close never arrived and the page stayed in select mode with the
        // chat hidden. Close it here on the actor actually played (a page with
        // no screen open ignores this).
        require('./core/browser-modal').pushModal(actorId, 'charselect:close', {});
        console.log(`[whitelist] Spawn locData applied successfully for ${character.first_name} ${character.last_name}`);
        
        // Sync the database inventory to the client (with reconciliation)
        await inventoryService.syncInventoryToClient(actorId, character.id);
        
      } catch (err) {
        console.error(`[whitelist] Failed to apply locationalData:`, err.message);
      }
    }

    return true;
  } catch (err) {
    console.error(`[whitelist] Could not bring character ${character && character.id} into the world for user ${userId}:`, err);
    if (typeof mp !== 'undefined') mp.kick(userId);
    return false;
  }
}

module.exports = {
  STARTER_KIT,
  grantStarterKit,
  checkWhitelist,
  enterWorld,
  reviveBeforeSpawn,
  placeAtSavedLocation,
  accountIdFromProfileId
};
