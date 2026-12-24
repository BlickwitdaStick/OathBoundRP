/**
 * death-service.js
 *
 * Morte e resgate com consequência real (Heavy RP).
 *
 *   HP<=0 → estado DOWNED (bloqueia gameplay/fala via core/action-policy.js,
 *           que já restringe esses estados) → ou:
 *     (a) outro jogador usa /rescue a tempo → volta pra NORMAL com uma
 *         pequena estabilização de vida; ou
 *     (b) ninguém socorre dentro de DOWNED_MS (rp.downedSeconds, 60 s) →
 *         penalidade de ouro via core/transaction-service (atômico), snapshot
 *         de quem estava por perto em audit_logs (evidência de RDM pra staff),
 *         e o personagem acorda no templo mais próximo (core/temple-locator.js).
 *
 * The downed pose (2026-11-21). SkyMP has no "essential" or bleedout state:
 * at 0 health the server calls MpActor::Kill, and the client's
 * deathService.killActor ragdolls the player (pushActorAway) and blocks every
 * other animation until it is resurrected. That was the ragdoll players saw
 * for the whole four minutes. Now, shortly after the death event (properties
 * cannot be set inside it), the actor is resurrected where it fell
 * (mp.set isDead false, no teleport), and once the client has stood it up it
 * gets the vanilla bleedout animation (Debug.SendAnimationEvent BleedOutStart,
 * the same event the game plays for an essential actor) and SetDontMove. The
 * player is alive but on one knee. A short ragdoll at the moment of the fall
 * remains: avoiding it needs the kill itself to be skipped in the SkyMP
 * server, which the gamemode cannot do. Another kill while downed (someone
 * keeps hitting) re-runs the same revive and pose; the 60 s do not restart.
 */

const db = require('./database');
const commands = require('./commands');
const characterState = require('./core/character-state');
const { STATES } = characterState;
const transactionService = require('./core/transaction-service');
const panelRefreshBus = require('./core/panel-refresh-bus');
const rangeUtils = require('./core/range-utils');
const hitEvents = require('./core/hit-events');
const deathEvents = require('./core/death-events');
// Este arquivo ja usava a forma de objeto antes do achado 2.13 (era um dos
// dois que estavam certos). Passou a usar o helper pra que exista um lugar
// so onde a forma do `self` e decidida — enquanto a construcao estava
// duplicada aqui, corrigir `core/papyrus.js` nao alcancava este arquivo.
const { actorRef } = require('./core/papyrus');
const skymp = require('./core/skymp-adapter');
const interactionRegistry = require('./core/interaction-registry');
const { createTempleLocator } = require('./core/temple-locator');

// Temple of Kynareth, Whiterun (cell 0x165a7), on the floor near the healers.
// Checked against Skyrim.esm on 2026-11-21.
const RESPAWN_POS = [-14, -123, 70];

// FormID da celula de respawn (Templo de Kynareth).
//
// ⚠️ Era `RESPAWN_CELL = '0x162e2'`, e o `0x` nao e detalhe cosmetico.
// **[DOC]** `FormDesc.cpp` (`SKYMP_UPSTREAM_REFERENCE.md` §8.5): a forma
// canonica e hex **sem prefixo**, `:`, nome do arquivo — `"162e2:Skyrim.esm"`.
// E `FormDesc::FromString` **nao valida**: uma string sem `:` cai no ramo sem
// arquivo e resolve para `0xff000000 + id`, a faixa de forms gerados pelo
// servidor. Nao da erro, nao loga, e aponta para outro lugar. Ver §10 da
// `REVISAO_REALIDADE_COMPARTILHADA.md`.
//
// O numero em si continua **nao verificado in-game** — veio herdado e ninguem
// abriu o ESM para conferir que 0x162e2 e o Templo. O que esta rodada conserta e
// o formato, que era um defeito certo; o valor e observacao da Fase 0.
// 0x162e2 was never a cell: in Skyrim.esm it is an object placed in the Blue
// Palace, so respawned players landed in a cell that does not exist. The
// Temple of Kynareth is CELL 0x165a7 (WhiterunTempleofKynareth).
const RESPAWN_CELL_FORM_ID = 0x165a7;
const RESPAWN_CELL_FALLBACK = '165a7:Skyrim.esm';

/**
 * A celula de respawn como `FormDesc`.
 *
 * Derivada por `mp.getDescFromId` **[DOC]** (§8.3) quando disponivel, em vez de
 * escrita a mao: o servidor sabe de qual arquivo aquele FormID veio, e derivar
 * sobrevive a mudanca de load order. O literal fica so como rede — o
 * `market-stalls-service` ja trata `getDescFromId` como possivelmente ausente.
 */
function respawnCellDesc() {
  if (typeof mp !== 'undefined' && typeof mp.getDescFromId === 'function') {
    try {
      const desc = mp.getDescFromId(RESPAWN_CELL_FORM_ID);
      if (typeof desc === 'string' && desc) return desc;
    } catch (err) {
      console.error('[death-service] getDescFromId falhou para a celula de respawn:', err.message);
    }
  }
  return RESPAWN_CELL_FALLBACK;
}
const DEATH_PENALTY_COINS = 50;
const DEATH_PENALTY_PERCENTAGE = 0.1; // 10% do ouro atual, o que for maior

const serverOptions = require('./core/server-options');

// How long a player stays downed before waking at the nearest temple (the
// rescue window). `rp.downedSeconds`, 60 by default.
const DOWNED_MS = serverOptions.get('rp.downedSeconds') * 1000;
// The revive cannot happen inside the death event: SkyMP refuses property
// writes for the dying actor there (PercentagesBinding::Set).
const DOWNED_REVIVE_DELAY_MS = 750;
// The client resurrects in two steps (remove ragdoll, then GetUpBegin). The
// bleedout event is sent after that, and once more in case the first one
// landed while the get-up animation was still playing.
const DOWNED_POSE_DELAYS_MS = [3000, 7000];
// Health while downed: enough that a single stray hit does not kill again.
const DOWNED_HEALTH = 0.25;
// After the teleport the cell loads; the pose is cleared again once it has.
const WAKE_CLEANUP_DELAY_MS = 4000;
const ANIM_DOWNED_START = 'BleedOutStart';
const ANIM_DOWNED_STOP = 'BleedOutStop';
// A hit or a stagger can stand the body up out of the pose: it is sent again
// this often while the player is downed.
const DOWNED_POSE_REFRESH_MS = 5000;
// Puts the player's weapon or spells away once, when the value changes.
const SHEATHE_PROPERTY = 'obSheathe';
const SHEATHE_SNIPPET = `
  if (!ctx.value || ctx.value === ctx.state.obSheathe) return;
  ctx.state.obSheathe = ctx.value;
  try {
    var p = ctx.sp.Game.getPlayer();
    if (p && p.isWeaponDrawn()) ctx.sp.Input.tapKey(ctx.sp.Input.getMappedKey('Ready Weapon', 0));
  } catch (e) {}
`;

const templeLocator = createTempleLocator();
const RESCUE_RANGE = 300;
// Mesmo raio da fala normal: quem podia ouvir a cena é quem entra na evidência.
const DEATH_CONTEXT_RANGE = require('./core/proximity-ranges').RANGES.say;
const STABILIZE_HEALTH = 25;
const INITIATE_RANGE = 800;
const DAMAGE_SPIKE_THRESHOLD = 25; // heurística: pontos de vida perdidos num único tick de 2s

// characterId -> { actorId, downedAt, timer, poseTimers }
const _downedPlayers = new Map();
// actorId -> última leitura de Health (pra detectar picos de dano)
const _lastHealth = new Map();

/**
 * actorId -> já detectamos a queda deste ator no polling. Era
 * `mp.get/set(actorId, '_wasDead')`, uma property que nunca foi registrada com
 * `mp.makeProperty` — o SkyMP lança "Property '_wasDead' doesn't exist" e o
 * laço inteiro morria a cada 2s. Estado do servidor, não precisa ir ao cliente.
 */
const _wasDead = new Map();
// characterId -> quem o derrubou, capturado por `mp.onDeath` no instante da
// queda. Precisa sobreviver até o bleed-out, que acontece minutos depois.
const _killers = new Map();

/**
 * Grava um episódio de agressão relatado pelo cliente.
 *
 * É evidência, não atribuição definitiva: o evento vem de `makeEventSource`,
 * que roda na máquina do jogador (`CONTRIBUTING.md` §3.6). Vale como rastro
 * pra staff arbitrar denúncia de RDM — e é estritamente melhor que o
 * `checkDamageSpike`, que chama de agressão qualquer queda de 25 de vida e não
 * sabe dizer quem bateu.
 *
 * Uma linha por episódio, não por golpe: ver a explicação em core/hit-events.js.
 */
async function logCombatEpisode(episodio) {
  const agressor = commands.getActiveCharacterData(episodio.agressor);
  const alvo = commands.getActiveCharacterData(episodio.alvo);

  try {
    await db.query(
      'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
      [
        'combat:episode',
        agressor?.accountId || null,
        alvo?.accountId || null,
        JSON.stringify({
          agressorCharacterId: agressor?.characterId || null,
          alvoCharacterId: alvo?.characterId || null,
          golpes: episodio.golpes,
          powerAttacks: episodio.powerAttacks,
          sneakAttacks: episodio.sneakAttacks,
          bashAttacks: episodio.bashAttacks,
          bloqueados: episodio.bloqueados,
          duracaoMs: episodio.duracaoMs,
          // Deixa explicito na propria evidencia de onde ela veio, pra que
          // ninguem a trate como prova numa arbitragem.
          origem: 'cliente (makeEventSource) — evidencia, nao prova'
        })
      ]
    );
  } catch (err) {
    console.error('[death-service] Falha ao registrar episodio de combate:', err.message);
  }
}

function initDeathService() {
  if (typeof mp === 'undefined') return;
  if (typeof mp.makeProperty === 'function') {
    mp.makeProperty(SHEATHE_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: SHEATHE_SNIPPET, updateNeighbor: '' });
  }
  console.log('[death-service] Initializing Death and Respawn hooks...');

  // Every temple cell must be a CELL on this server. A wrong id froze every
  // player once (0x162e2 is an object); a temple that fails is dropped.
  const dropped = templeLocator.validate(mp);
  const temples = templeLocator.temples();
  console.log(`[death-service] ${temples.length} temples for waking downed players: ${temples.map((t) => t.key).join(', ')}` +
    (dropped.length ? ` (dropped: ${dropped.join(', ')})` : ''));

  // Agressão relatada pelo cliente. Substitui, quando confirmado in-game, a
  // heurística de `checkDamageSpike` — que só existe porque estava pendurada
  // no polling. Ver core/hit-events.js.
  hitEvents.start((episodio) => {
    logCombatEpisode(episodio).catch(err =>
      console.error('[death-service] Falha no episodio de combate:', err.message)
    );
  });

  // ── Caminho primário: o hook nativo ────────────────────────────────────────
  //
  // `mp.onDeath` existe desde sempre e este projeto não usava — a evidência
  // está em `misc/tests/test_isdead.js` do repositório upstream. Ele entrega
  // duas coisas que o polling nunca daria:
  //
  //   1. O momento exato da morte, no frame em que acontece. O polling de 2s
  //      atrasava o `DOWNED` em até dois segundos, o que numa cena de RP é a
  //      diferença entre a cena funcionar e não funcionar.
  //   2. `killerId` — quem matou. A documentação de combate deste projeto
  //      chegou a registrar que "não há hook confiável de quem atacou quem";
  //      para o momento da morte, há. É atribuição direta, não a inferência
  //      por proximidade que o `logDeathContext` faz.
  //
  // `killerId` é `0` quando não há autor: queda, veneno, afogamento.
  //
  // ⚠️ Isto era `mp.onDeath = (...) => {...}` — atribuição direta, e portanto
  // posse exclusiva do hook. Passou a ser uma assinatura em
  // `core/death-events.js` em 08/08/2026, antes de existir um segundo
  // consumidor, porque o segundo consumidor já está previsto: o
  // `hunting-service` do `HOSTILE_MOB_ACTIVATION_DECISION.md` §7.3 precisa do
  // mesmo hook para um pipeline separado (§11.4). Com a atribuição direta, ele
  // teria apagado esta linha em silêncio, e a morte de jogador pararia de ser
  // detectada pelo caminho primário sem erro nenhum — o polling de 2 s abaixo
  // disfarçaria com dois segundos de atraso.
  //
  // `handlePlayerDowned` já sai em O(1) quando o ator não é um personagem ativo
  // (`getActiveCharacterData` devolve undefined), que é o requisito da §7.2:
  // com fauna ativa este hook dispara constantemente, e o caminho de morte não
  // pode tocar o banco antes de decidir que o assunto é dele.
  //
  // ⚠️ O retorno deste handler decide se o SERVIDOR respawna o ator sozinho.
  // Ver o contrato em `core/death-events.js`. Devolver `false` é o que impede
  // `DeathEvent::OnFireSuccess` de chamar `RespawnWithDelay()` — sem isso, o
  // jogador levanta aos 25 s (o `spawnDelay` padrao do upstream) no meio dos 4
  // minutos de bleed-out, e passam a existir duas autoridades sobre o mesmo
  // estado. Era o bloqueador de Fase 0 da `REVISAO_REALIDADE_COMPARTILHADA.md`
  // §6.2.
  //
  // A reivindicacao e SINCRONA e O(1) de proposito: o motor le o retorno no
  // mesmo frame, entao ela nao pode esperar `handlePlayerDowned` (que e async e
  // toca o banco). `getActiveCharacterData` responde do cache em memoria, que e
  // exatamente a mesma checagem que `handlePlayerDowned` faz primeiro.
  //
  // So reivindica personagem ativo. Um lobo morto nao tem `characterData`, o
  // retorno fica `undefined`, e o servidor respawna a fauna normalmente — que e
  // o requisito da §7.2 do `HOSTILE_MOB_ACTIVATION_DECISION.md` e a razao de o
  // barramento agregar retorno em vez de bloquear tudo.
  deathEvents.subscribe('death-service', (actorId, killerId) => {
    try {
      const nossa = Boolean(commands.getActiveCharacterData(actorId));

      handlePlayerDowned(actorId, killerId).catch(err =>
        console.error('[death-service] Falha ao processar queda (onDeath):', err.message)
      );

      // Assumimos o ciclo inteiro: `/rescue` devolve ao jogo, e o bleed-out
      // chama `executeRespawn`, que e o unico caminho com penalidade, transicao
      // de estado e refresh de painel. O respawn nativo nao faz nada disso —
      // por isso ele e bloqueado, e nao apenas reagendado.
      return nossa ? false : undefined;
    } catch (err) {
      console.error('[death-service] Erro no hook onDeath:', err.message);
      // Erro nosso nao pode virar decisao de mundo: sem reivindicacao, o
      // servidor faz o que faria sem este modulo.
      return undefined;
    }
  });

  // ── Rede de segurança: o polling que existia antes ─────────────────────────
  //
  // Mantido de propósito, por dois motivos:
  //
  //   - `mp.onDeath` ainda não foi confirmado numa sessão real deste servidor.
  //     Se ele não disparar como esperado, o polling ainda pega a queda — com
  //     atraso, mas pega. `handlePlayerDowned` é idempotente por personagem
  //     (`_downedPlayers`), então os dois caminhos juntos não duplicam nada.
  //   - `checkDamageSpike` depende de ler vida ao longo do tempo, e não tem
  //     equivalente em `onDeath`: ele existe pra registrar agressão que NÃO
  //     matou.
  //
  // Quando o teste in-game confirmar o `onDeath`, o laço pode virar só o
  // `checkDamageSpike` — ou sair de vez, se o evento de hit por
  // `makeEventSource` substituir a heurística. Ver
  // docs/technical/SKYMP_UPSTREAM_REFERENCE.md 2.5.
  setInterval(() => {
    try {
      pollPlayersOnce();
    } catch (err) {
      console.error('[death-service] Error polling health:', err.message);
    }
  }, 2000);
}

/**
 * Uma passada do polling de rede de segurança (ver comentário no init):
 * detecta queda por `Actor.IsDead` e alimenta a heurística de dano.
 * Exportada para teste.
 */
function pollPlayersOnce() {
  // Para cada profileId de player 1..50
  for (let pId = 1; pId <= 50; pId++) {
    const actors = mp.getActorsByProfileId(pId);
    if (!actors || actors.length === 0) continue;

    for (const actorId of actors) {
      // The server has no Papyrus Actor.IsDead / GetActorValuePercentage
      // ("Method not found" twice per player every 2 s): read its own
      // isDead and percentages properties. One body failing skips only it.
      let isDead;
      let healthPct;
      try {
        isDead = mp.get(actorId, 'isDead');
        const p = mp.get(actorId, 'percentages');
        healthPct = p ? p.health : undefined;
      } catch {
        continue;
      }

      if (typeof isDead === 'boolean') {
        const wasDead = _wasDead.get(actorId) === true;
        if (isDead && !wasDead) {
          handlePlayerDowned(actorId).catch(err => console.error('[death-service] Falha ao processar queda:', err.message));
          _wasDead.set(actorId, true);
        } else if (!isDead && wasDead) {
          _wasDead.set(actorId, false);
        }
      }

      // Escala 0..100 (pontos percentuais da vida máxima): é nessa unidade
      // que DAMAGE_SPIKE_THRESHOLD é lido.
      if (typeof healthPct === 'number' && Number.isFinite(healthPct)) {
        checkDamageSpike(actorId, Math.round(healthPct * 100));
      }

      // Last Tamriel position, for a fall inside a cell the temple table does
      // not know (a mod's interior).
      try { templeLocator.remember(actorId, mp.get(actorId, 'locationalData')); } catch { /* actor gone */ }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Queda → DOWNED
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {number} actorId
 * @param {number} [killerId] FormID de quem matou, vindo de `mp.onDeath`.
 *   `0`/ausente quando não há autor (queda, veneno) ou quando a queda veio pelo
 *   polling, que não sabe quem foi.
 */
/**
 * Stands a character back up: alive, full health, out of the bleedout pose,
 * state NORMAL, any pending bleed-out cancelled. Used at login and by /revive.
 * @returns {boolean} whether there was anything to undo
 */
function reviveNow(actorId, characterId) {
  let wasDead = false;
  try { wasDead = Boolean(mp.get(actorId, 'isDead')); } catch { /* unknown */ }
  let noHealth = false;
  try {
    const p = mp.get(actorId, 'percentages');
    noHealth = Boolean(p) && typeof p.health === 'number' && p.health <= 0;
  } catch { /* unknown */ }
  const state = characterState.get(characterId);
  const entry = _downedPlayers.get(characterId);
  if (entry) {
    clearTimeout(entry.timer);
    clearPoseTimers(entry);
    _downedPlayers.delete(characterId);
  }
  const stuck = wasDead || noHealth || Boolean(entry) || state === STATES.DOWNED || state === STATES.DEAD;
  if (!stuck) return false;
  shieldDowned(actorId, false);
  if (wasDead) mp.set(actorId, 'isDead', false);
  _wasDead.set(actorId, false);
  try { mp.set(actorId, 'percentages', { health: 1, magicka: 1, stamina: 1 }); } catch { /* not spawned yet */ }
  try { leaveDownedPose(actorId); } catch { /* not spawned yet */ }
  characterState.set(characterId, STATES.NORMAL, {});
  return true;
}

/** Actors being knocked down and stood up by forceStandUp: not a real fall. */
const _forcing = new Set();
/** Actors being executed (hold-law-service.js): their fall is the CK. */
const _executing = new Set();

/**
 * For a body the server counts alive but the client still shows ragdolled:
 * kill it on the server and revive it DOWNED_REVIVE_DELAY_MS later, so the
 * client gets a fresh resurrect after its kill has played.
 */
function forceStandUp(actorId) {
  if (typeof mp === 'undefined' || _forcing.has(actorId)) return;
  _forcing.add(actorId);
  try { mp.set(actorId, 'isDead', true); } catch { /* not spawned */ }
  later(DOWNED_REVIVE_DELAY_MS, () => {
    mp.set(actorId, 'isDead', false);
    _wasDead.set(actorId, false);
    mp.set(actorId, 'percentages', { health: 1, magicka: 1, stamina: 1 });
  });
  later(DOWNED_POSE_DELAYS_MS[0], () => {
    _forcing.delete(actorId);
    leaveDownedPose(actorId);
  });
}

/** /revive's target: a player number, a hex actor id, or the caller. */
function reviveTarget(actorId, args) {
  const arg = String(args || '').trim();
  if (!arg) return actorId;
  const n = require('./core/character-numbers').parseCharacterNumber(arg);
  const byNumber = n === null ? null : commands.getActorByCharacterNumber(n);
  if (byNumber) return byNumber;
  const hex = Number.parseInt(arg.replace(/^0x/i, ''), 16);
  return Number.isFinite(hex) && commands.getActiveCharacterData(hex) ? hex : null;
}

/**
 * Login safety net. The downed timer and its revive live in memory, but SkyMP
 * saves isDead with the character and DOWNED is a durable state: after a
 * server restart or a disconnect while down, the player came back dead with
 * nothing left to wake them — Skyrim's death fade, a black screen with every
 * menu and the console locked. Clear it before the client spawns.
 */
function recoverOnLogin(actorId, characterId) {
  if (typeof mp === 'undefined' || !characterId) return false;
  const fixed = reviveNow(actorId, characterId);
  if (fixed) {
    console.log(`[death-service] char=${characterId} came back dead/downed from before; revived at login.`);
    later(8000, () => commands.sendNotification(actorId, 'You wake up. Your wounds were tended while you were away.'));
  }
  return fixed;
}

async function handlePlayerDowned(actorId, killerId) {
  const character = commands.getActiveCharacterData(actorId);
  if (!character) return;
  if (_forcing.has(actorId)) return;
  // An execution's body falls for good: no downed minute, no temple.
  if (_executing.has(actorId)) return;
  // Staff god mode: the fall is undone (god-mode-service.js).
  if (require('./god-mode-service').absorbDeath(actorId)) {
    _wasDead.set(actorId, false);
    return;
  }
  const already = _downedPlayers.get(character.characterId);
  if (already) {
    // Killed again while downed: stand the body back up into the pose. The
    // downed timer keeps running from the first fall.
    enterDownedPose(already);
    return;
  }

  console.log(`[death-service] Player Actor ${actorId.toString(16)} caiu. Estado: DOWNED.`);
  characterState.set(character.characterId, STATES.DOWNED, { downedAt: Date.now() });
  commands.broadcastProximityMessage(actorId, '* The body falls to the ground, wounded and bleeding.', 1500);
  panelRefreshBus.requestRefresh(actorId, 'status');

  // Registra a autoria no instante em que ela é conhecida. Guardar junto do
  // estado, e não só no log, é o que permite ao `bleedOut` gravar quem matou
  // mesmo minutos depois — a informação vem do hook e não se recupera sozinha.
  await logKiller(actorId, character.characterId, killerId);

  const timer = setTimeout(() => {
    bleedOut(actorId, character.characterId).catch(err => console.error('[death-service] Falha no bleed-out:', err.message));
  }, DOWNED_MS);
  // unref: um bleed-out pendente não deve impedir o processo (ou os testes) de encerrar.
  if (typeof timer.unref === 'function') timer.unref();

  const entry = { actorId, downedAt: Date.now(), timer, poseTimers: [] };
  _downedPlayers.set(character.characterId, entry);
  shieldDowned(actorId, true);
  enterDownedPose(entry);
  commands.sendNotification(actorId,
    `You are badly wounded. Someone nearby can look at you and press H (or /rescue) to help you up; otherwise you wake at the nearest temple in ${Math.round(DOWNED_MS / 1000)} seconds.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Downed pose: alive, on one knee, not a ragdoll
// ─────────────────────────────────────────────────────────────────────────────

function later(ms, fn) {
  const t = setTimeout(() => {
    try { fn(); } catch (err) { console.error('[death-service] Downed pose step failed:', err.message); }
  }, ms);
  if (typeof t.unref === 'function') t.unref();
  return t;
}

function clearPoseTimers(entry) {
  for (const t of entry.poseTimers || []) { clearTimeout(t); clearInterval(t); }
  entry.poseTimers = [];
}

/** Creatures and NPCs leave a downed player alone (god-mode-service.js). */
function shieldDowned(actorId, on) {
  try { require('./god-mode-service').shield(actorId, on); } catch (err) {
    console.error('[death-service] Could not shield the downed player:', err.message);
  }
}

/** Puts the player's weapon away. */
function sheathe(actorId) {
  if (typeof mp === 'undefined') return;
  try { mp.set(actorId, SHEATHE_PROPERTY, Date.now()); } catch { /* actor gone */ }
}

function playDownedAnimation(actorId, start) {
  const self = actorRef(actorId);
  mp.callPapyrusFunction('global', 'Debug', 'SendAnimationEvent', null, [self, start ? ANIM_DOWNED_START : ANIM_DOWNED_STOP]);
  mp.callPapyrusFunction('method', 'Actor', 'SetDontMove', self, [Boolean(start)]);
}

/**
 * Revives the fallen actor where it lies and puts it in the bleedout pose.
 * Steps run on timers (see the constants); each checks the actor is still
 * downed, so a rescue in between wins.
 */
function enterDownedPose(entry) {
  if (typeof mp === 'undefined') return;
  clearPoseTimers(entry);
  const { actorId } = entry;
  const stillDowned = () => [..._downedPlayers.values()].includes(entry);

  entry.poseTimers.push(later(DOWNED_REVIVE_DELAY_MS, () => {
    if (!stillDowned()) return;
    // No teleport: MpActor::SetIsDead(false) respawns in place.
    mp.set(actorId, 'isDead', false);
    _wasDead.set(actorId, false);
    mp.set(actorId, 'percentages', { health: DOWNED_HEALTH, magicka: 0, stamina: 0 });
  }));
  for (const ms of DOWNED_POSE_DELAYS_MS) {
    entry.poseTimers.push(later(ms, () => {
      if (stillDowned()) playDownedAnimation(actorId, true);
    }));
  }
  entry.poseTimers.push(later(DOWNED_POSE_DELAYS_MS[DOWNED_POSE_DELAYS_MS.length - 1], () => {
    if (!stillDowned()) return;
    const t = setInterval(() => {
      if (!stillDowned()) { clearInterval(t); return; }
      try { playDownedAnimation(actorId, true); } catch { /* actor gone */ }
    }, DOWNED_POSE_REFRESH_MS);
    if (typeof t.unref === 'function') t.unref();
    entry.poseTimers.push(t);
  }));
}

/** Gets the actor off its knee and lets it move again. */
function leaveDownedPose(actorId) {
  if (typeof mp === 'undefined') return;
  try {
    playDownedAnimation(actorId, false);
  } catch (err) {
    console.error('[death-service] Could not clear the downed pose:', err.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Socorro (comando /rescue)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Estabiliza um alvo DOWNED próximo, cancelando o bleed-out.
 * @param {number} rescuerActorId
 * @param {number} targetActorId
 */
async function rescueTarget(rescuerActorId, targetActorId) {
  if (rescuerActorId === targetActorId) {
    commands.sendNotification(rescuerActorId, 'You cannot rescue yourself — ask someone nearby for help.');
    return;
  }

  const rescuer = commands.getActiveCharacterData(rescuerActorId);
  const target = commands.getActiveCharacterData(targetActorId);
  if (!rescuer || !target) {
    commands.sendNotification(rescuerActorId, 'Invalid target.');
    return;
  }

  const downed = _downedPlayers.get(target.characterId);
  if (!downed) {
    commands.sendNotification(rescuerActorId, 'That character is not downed.');
    return;
  }

  const range = rangeUtils.assertRange(rescuerActorId, targetActorId, RESCUE_RANGE);
  if (!range.ok) {
    commands.sendNotification(rescuerActorId, range.reason);
    return;
  }

  clearTimeout(downed.timer);
  clearPoseTimers(downed);
  _downedPlayers.delete(target.characterId);
  // Socorrido a tempo: não houve morte, então a autoria deixa de ser relevante
  // (e o registro em audit_logs já guarda o que aconteceu, se a staff precisar).
  _killers.delete(target.characterId);

  characterState.set(target.characterId, STATES.NORMAL, {});
  shieldDowned(targetActorId, false);
  if (typeof mp !== 'undefined') {
    // `Actor.Resurrect` NÃO existe neste SkyMP (papyrus-catalog.js); o caminho
    // upstream é a property nativa `isDead` (docs/research/SKYMP_INTEGRATION_AUDIT.md §7).
    mp.set(targetActorId, 'isDead', false);
    leaveDownedPose(targetActorId);
    mp.callPapyrusFunction('method', 'Actor', 'SetActorValue', actorRef(targetActorId), ['Health', STABILIZE_HEALTH]);
    _wasDead.set(targetActorId, false);
  }

  commands.sendNotification(rescuerActorId, 'You stabilized the wounded.');
  commands.sendNotification(targetActorId, 'You were rescued and come to, weakened.');
  commands.broadcastProximityMessage(rescuerActorId, '* Presta socorro a um ferido caído por perto.', 600);
  panelRefreshBus.requestRefresh(targetActorId, 'status');
}

/**
 * Fase 2 de docs/technical/PLAYER_ACTION_SHORTCUTS_PLAN.md: `/rescue` no
 * menu `[E]`, não só como comando digitado.
 *
 * `canSee` é o mecanismo do próprio framework pra "ação condicional ao
 * estado do alvo" (o mesmo que `trade.request` já usa pra sumir do menu de
 * quem já está numa troca) — não precisei inventar nada novo em
 * `interaction-registry.js`. Só aparece pra quem está DOWNED de verdade;
 * quem tentar contra outro estado nunca vê o botão, e o `execute` roda
 * exatamente `rescueTarget`, que já revalida tudo do zero (auto-socorro,
 * personagem ativo, DOWNED, alcance) — o menu sugere, `rescueTarget`
 * decide, mesma garantia que o resto do Interaction Framework já tem.
 *
 * `rescueTarget` já manda as próprias notificações de sucesso/falha —
 * `execute` não retorna `message`, pra não duplicar.
 */
function registerInteractions() {
  interactionRegistry.register({
    id: 'death.rescue',
    module: 'death',
    target: interactionRegistry.TARGET_TYPES.PLAYER,
    label: 'Rescue',
    section: 'social',
    order: 15,
    distance: RESCUE_RANGE,
    audit: interactionRegistry.AUDIT_LEVELS.GAMEPLAY,
    canSee: async ctx => {
      const target = commands.getActiveCharacterData(ctx.target.actorId);
      return Boolean(target && _downedPlayers.has(target.characterId));
    },
    execute: async ctx => {
      await rescueTarget(ctx.actorId, ctx.target.actorId);
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Bleed-out → penalidade + respawn
// ─────────────────────────────────────────────────────────────────────────────

async function bleedOut(actorId, characterId) {
  const downed = _downedPlayers.get(characterId);
  if (downed) {
    clearTimeout(downed.timer);
    clearPoseTimers(downed);
  }
  _downedPlayers.delete(characterId);
  console.log(`[death-service] Personagem ${characterId} sangrou ate a morte sem socorro.`);

  characterState.set(characterId, STATES.DEAD, {});
  await logDeathContext(actorId, characterId, 'bleed_out');
  // O contexto já foi gravado com a autoria; a partir daqui o mapa não é mais
  // necessário e mantê-lo vazaria memória a cada morte.
  _killers.delete(characterId);

  const gold = await transactionService.getGold(characterId);
  const penalty = Math.min(gold, Math.max(DEATH_PENALTY_COINS, Math.floor(gold * DEATH_PENALTY_PERCENTAGE)));
  if (penalty > 0) {
    await transactionService.removeGold({ characterId, amount: penalty, reason: 'death_penalty', module: 'death' });
  }

  commands.broadcastProximityMessage(actorId, '* The body stops moving.', 1500);
  panelRefreshBus.requestRefresh(actorId, 'status');

  // Morte permanente: o personagem não respawna, é aposentado. Mesmo caminho do
  // /permakill da staff (`status='retired'`, nunca DELETE) — a diferença é que
  // aqui quem decidiu foi a mecânica, não uma pessoa, então o motivo registrado
  // no audit log diz isso.
  //
  // Desligado por padrão. Ligar isto muda o significado de toda cena de
  // combate do servidor, então é uma decisão de operação, não um detalhe.
  if (serverOptions.get('rp.permadeathEnabled')) {
    await retireOnPermadeath(actorId, characterId);
    return penalty;
  }

  // The downed minute was the wait; the player wakes at the temple now.
  await executeRespawn(actorId, characterId, penalty);

  return penalty;
}

/**
 * Aposenta o personagem por morte permanente.
 *
 * Não reaproveita `admin-service.retireCharacter` de propósito: aquele valida
 * permissão de staff e exige um actorId de quem executou. Aqui não há
 * executor — quem aposentou foi a regra do servidor.
 */
async function retireOnPermadeath(actorId, characterId, opts = {}) {
  try {
    await db.query('UPDATE characters SET status = ? WHERE id = ?', ['retired', characterId]);
    await require('./core/character-numbers').releaseNumber(db, characterId)
      .catch((err) => console.error('[death-service] Could not release character number:', err.message));
    await db.query(
      'INSERT INTO audit_logs (action, target_account_id, details) VALUES (?, NULL, ?)',
      [opts.action || 'death:permadeath', opts.details || `characterId=${characterId} motivo=bleed_out com rp.permadeathEnabled`]
    );

    commands.sendNotification(
      actorId,
      opts.message || 'Your character has died permanently and will not return. Create a new one from the panel.'
    );
    console.log(`[death-service] PERMADEATH: personagem ${characterId} aposentado.`);

    // Kick com folga pra mensagem ser lida. `whitelist.js` só libera spawn com
    // `status='approved'`, então uma reconexão já não encontra este personagem.
    if (typeof mp !== 'undefined') {
      const kickTimer = setTimeout(() => {
        // `mp.kick` recebe `userId`, nao FormID; o adaptador converte pelo
        // `getUserByActor`. Ver docs/research/SKYMP_INTEGRATION_AUDIT.md §6.
        try { skymp.kick(actorId); } catch (err) { console.error('[death-service] Falha ao kickar apos permadeath:', err.message); }
      }, 8000);
      if (typeof kickTimer.unref === 'function') kickTimer.unref();
    }
  } catch (err) {
    console.error('[death-service] Falha ao aposentar personagem por permadeath:', err.message);
  }
}

/**
 * An execution at the chopping block (hold-law-service.js): the body falls and
 * the character is retired for good, like a permadeath, whatever
 * rp.permadeathEnabled says. The downed minute and the temple are skipped.
 */
async function executeCharacter(actorId, characterId, details) {
  _executing.add(actorId);
  try {
    if (typeof mp !== 'undefined') {
      try { mp.set(actorId, 'isDead', true); } catch { /* not spawned */ }
    }
    characterState.set(characterId, STATES.DEAD, { executed: true });
    await retireOnPermadeath(actorId, characterId, {
      action: 'death:execution',
      details: `characterId=${characterId} ${details || ''}`.trim(),
      message: 'You were executed. Your character is dead and will not return. Create a new one from the panel.'
    });
  } finally {
    const t = setTimeout(() => _executing.delete(actorId), 30000);
    if (t.unref) t.unref();
  }
}

async function executeRespawn(actorId, characterId, penalty = 0) {
  if (typeof mp === 'undefined') return;

  try {
    // Where the actor lies decides the temple; read it before the teleport.
    let fellAt = null;
    try { fellAt = mp.get(actorId, 'locationalData'); } catch { /* unknown: default temple */ }
    const found = templeLocator.nearestTemple(fellAt, actorId);
    const temple = found ? found.temple : null;

    // Ver nota em handleRescue: `isDead`, não `Actor.Resurrect` (inexistente).
    // Normally already alive (the downed pose revived it); this covers a fall
    // seen only by the polling, before the revive ran.
    mp.set(actorId, 'isDead', false);
    leaveDownedPose(actorId);

    // ⚠️ As tres chaves e os tres tipos sao exigencia do addon nativo, nao
    // convencao nossa. **[DOC]** `LocationalDataBinding::Set` (§8.4) le
    // `cellOrWorldDesc` (string), `pos` (array) e `rot` (array) via
    // `NapiHelper::ExtractString` / `ExtractNiPoint3`, que **lancam** quando o
    // tipo nao bate. Este objeto era `{ pos, worldOrCell, angleZ }`: sem
    // `cellOrWorldDesc`, `Get()` devolvia `undefined`, que nao e string, e o
    // `mp.set` lancava — derrubando as linhas seguintes junto (`_wasDead`,
    // `characterState`, notificacao, painel). O `catch` abaixo engolia como
    // "Failed to respawn actor" e o personagem ficava ressuscitado onde caiu,
    // com o estado travado em DEAD.
    //
    // A forma certa ja estava declarada em `types/mp.d.ts` e ja era usada pelo
    // `governance-service` ao prender alguem. O `typecheck` e informativo
    // (`ARCHITECTURE.md` §1.4), entao nunca reclamou da divergencia.
    mp.set(actorId, 'locationalData', temple
      ? { cellOrWorldDesc: temple.cellDesc, pos: temple.pos.slice(), rot: temple.rot.slice() }
      : { cellOrWorldDesc: respawnCellDesc(), pos: RESPAWN_POS, rot: [0, 0, 0] });
    mp.set(actorId, 'percentages', { health: 1, magicka: 1, stamina: 1 });
    _wasDead.set(actorId, false);
    // The cell change can swallow the first BleedOutStop: send it again once
    // the temple has loaded, or the player stays on one knee.
    later(WAKE_CLEANUP_DELAY_MS, () => { leaveDownedPose(actorId); sheathe(actorId); });
    shieldDowned(actorId, false);

    characterState.set(characterId, STATES.NORMAL, {});
    console.log(`[death-service] Actor ${actorId.toString(16)} woke at ${temple ? `${temple.key} (${found.reason})` : 'the fallback respawn'}.`);

    const where = temple ? temple.name : 'a temple';
    commands.sendNotification(actorId, penalty > 0
      ? `You were carried to the ${where} and wake up there. You lost ${penalty} Septims.`
      : `You were carried to the ${where} and wake up there.`);
    panelRefreshBus.requestRefresh(actorId, 'status');
  } catch (err) {
    console.error(`[death-service] Failed to respawn actor ${actorId.toString(16)}:`, err.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Evidência anti-RDM: quem estava por perto na hora da morte
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Não existe hook nativo confiável de "quem causou o dano" nesta base — o
 * contexto é por proximidade (mesmo padrão de commands.broadcastProximityMessage),
 * não uma atribuição definitiva. Ainda assim dá à staff uma trilha real pra
 * arbitrar denúncias de RDM, em vez de só a palavra dos jogadores.
 */
/**
 * Registra quem matou, quando o hook `mp.onDeath` informa.
 *
 * É a diferença entre evidência e atribuição. O `logDeathContext` lista quem
 * estava por perto — útil, mas circunstancial: numa briga de cinco pessoas,
 * cinco nomes aparecem e a staff decide no olho. Aqui é o servidor dizendo
 * quem foi.
 *
 * Guarda também em `_killers` porque a morte definitiva (`bleedOut`) acontece
 * até `rp.downedSeconds` depois, e o `killerId` só existe neste instante.
 */
async function logKiller(actorId, characterId, killerId) {
  if (!killerId) return null; // 0 ou ausente: queda, veneno, ou veio do polling

  const killerChar = commands.getActiveCharacterData(killerId);
  const killer = {
    actorId: killerId,
    characterId: killerChar ? killerChar.characterId : null,
    // Sem personagem carregado, o agressor é um NPC ou um ator do mundo — o
    // que por si só já é informação pra staff (morte por NPC não é RDM).
    name: killerChar ? `${killerChar.firstName} ${killerChar.lastName}`.trim() : null
  };

  _killers.set(characterId, killer);

  try {
    await db.query(
      'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
      ['death:killer', killerChar?.accountId || null, null, JSON.stringify({ characterId, killer })]
    );
  } catch (err) {
    console.error('[death-service] Falha ao registrar autoria da morte:', err.message);
  }

  return killer;
}

async function logDeathContext(actorId, characterId, cause) {
  const nearby = rangeUtils.nearbyActors(actorId, DEATH_CONTEXT_RANGE)
    .map(({ actorId: neighborId, distance }) => {
      const neighborChar = commands.getActiveCharacterData(neighborId);
      if (!neighborChar) return null;
      return {
        characterId: neighborChar.characterId,
        name: `${neighborChar.firstName} ${neighborChar.lastName}`.trim(),
        distance: Math.round(distance)
      };
    })
    .filter(Boolean);

  try {
    await db.query(
      'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
      // `killer` vem do hook nativo (atribuição); `nearby` é proximidade
      // (circunstancial). Guardar os dois no mesmo registro deixa claro pra
      // staff qual é qual.
      ['death:context', null, null, JSON.stringify({ characterId, cause, killer: _killers.get(characterId) || null, nearby })]
    );
  } catch (err) {
    console.error('[death-service] Falha ao registrar contexto de morte:', err.message);
  }

  return nearby;
}

// ─────────────────────────────────────────────────────────────────────────────
// Camada mínima de RP pro combate
//
// Não há hook nativo confiável de "quem atacou quem" nesta base (mesma
// limitação do contexto de morte acima). Em vez de simular enforcement que
// não dá pra garantir, isso cobre duas coisas honestamente buildáveis:
//   (a) /initiate — marcação explícita de abertura de conflito IC, criada
//       pelo próprio jogador, pra dar à staff evidência de que houve (ou
//       não houve) RP de abertura antes de um confronto;
//   (b) detecção automática de picos de dano via o mesmo polling de HP já
//       usado pra morte, registrando quem estava por perto — funciona
//       mesmo se ninguém usar /initiate.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * /initiate <actorId> <motivo> — registra em audit_logs uma marcação
 * explícita de início de conflito IC entre dois jogadores próximos.
 */
async function logCombatInitiation(actorId, targetActorId, reason) {
  const initiator = commands.getActiveCharacterData(actorId);
  const target = commands.getActiveCharacterData(targetActorId);
  if (!initiator || !target || actorId === targetActorId) {
    commands.sendNotification(actorId, 'Invalid target.');
    return;
  }
  if (!reason || !reason.trim()) {
    commands.sendNotification(actorId, 'Usage: /initiate <player#> <reason>');
    return;
  }

  const range = rangeUtils.assertRange(actorId, targetActorId, INITIATE_RANGE);
  if (!range.ok) {
    commands.sendNotification(actorId, range.reason);
    return;
  }

  try {
    await db.query(
      'INSERT INTO audit_logs (action, actor_account_id, target_account_id, details) VALUES (?, ?, ?, ?)',
      [
        'combat:initiate',
        initiator.accountId,
        target.accountId,
        JSON.stringify({ initiatorCharacterId: initiator.characterId, targetCharacterId: target.characterId, reason })
      ]
    );
  } catch (err) {
    console.error('[death-service] Falha ao registrar inicio de combate:', err.message);
  }

  commands.sendNotification(actorId, 'Start of the conflict recorded.');
  commands.broadcastProximityMessage(actorId, '* A tensao sobe visivelmente entre os dois.', 800);
}

/**
 * Detecta uma queda brusca de vida (heurística: >= DAMAGE_SPIKE_THRESHOLD
 * pontos num único tick de 2s) e registra o mesmo tipo de contexto de
 * proximidade usado na morte — cria um rastro mesmo sem /initiate.
 */
function checkDamageSpike(actorId, health) {
  const previous = _lastHealth.has(actorId) ? _lastHealth.get(actorId) : health;
  _lastHealth.set(actorId, health);

  if (health <= 0 || previous - health < DAMAGE_SPIKE_THRESHOLD) return;

  const character = commands.getActiveCharacterData(actorId);
  if (!character) return;

  logDeathContext(actorId, character.characterId, 'damage_spike').catch(
    err => console.error('[death-service] Falha ao registrar pico de dano:', err.message)
  );
}

/**
 * Esquece a última leitura de vida de um actorId (chamar na desconexão).
 *
 * `_lastHealth` é chaveado por actorId, e o SkyMP reaproveita actorId entre
 * sessões — mesma classe de bug do `staffCache` do admin-service, que fazia
 * quem entrasse depois herdar o cargo de um admin que já tinha saído.
 *
 * Aqui o efeito era pior porque é silencioso: se alguém sai com 500 de vida e
 * o slot é reaproveitado por outro jogador que entra com 100, o primeiro tick
 * de `checkDamageSpike` lê `previous = 500`, calcula uma queda de 400 e grava
 * um `damage_spike` no contexto de morte. O novo jogador aparece como tendo
 * apanhado de alguém sem ter levado um golpe — e essa linha é justamente o que
 * a staff usa pra arbitrar denúncia de RDM. O caso inverso (sair ferido, entrar
 * cheio) esconde uma agressão real, porque a diferença fica negativa.
 *
 * @param {number} actorId
 */
function cleanup(actorId) {
  _lastHealth.delete(actorId);
  _wasDead.delete(actorId);
  templeLocator.forget(actorId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Comandos
// ─────────────────────────────────────────────────────────────────────────────

function commandDefs() {
  return [
    {
      name: ['/revive'],
      description: '[Staff] Revive a stuck, dead or downed player where they stand',
      usage: '/revive [player#]',
      handler: (actorId, args) => {
        let staff = false;
        try { staff = Boolean(require('./admin-service').getRole(actorId)); } catch { /* no admin service */ }
        if (!staff) return commands.sendNotification(actorId, 'Staff only.');
        const targetActorId = reviveTarget(actorId, args);
        const target = targetActorId ? commands.getActiveCharacterData(targetActorId) : null;
        if (!target) return commands.sendNotification(actorId, 'Usage: /revive [player#] (online; no number revives yourself)');
        const fixed = reviveNow(targetActorId, target.characterId);
        // Not dead on the server but still on the ground: the client missed a
        // revive (it landed while the kill was playing). Kill and revive again.
        if (!fixed) forceStandUp(targetActorId);
        commands.sendNotification(actorId, 'Revived.');
        if (targetActorId !== actorId) commands.sendNotification(targetActorId, 'A member of staff revived you.');
        panelRefreshBus.requestRefresh(targetActorId, 'status');
      }
    },
    {
      name: ['/rescue'],
      description: 'Stabilize a downed character nearby, stopping the bleed-out',
      usage: '/rescue <player#>',
      handler: (actorId, args) => {
        const targetActorId = Number.parseInt(String(args || '').replace(/^0x/i, ''), 16);
        if (!Number.isFinite(targetActorId)) {
          commands.sendNotification(actorId, 'Usage: /rescue <player#>');
          return;
        }
        rescueTarget(actorId, targetActorId).catch(err => {
          console.error('[death-service] Falha ao processar socorro:', err.message);
          commands.sendNotification(actorId, 'Could not give aid.');
        });
      }
    },
    {
      name: ['/initiate'],
      description: 'Record the explicit start of an IC conflict (evidence for staff)',
      usage: '/initiate <player#> <reason>',
      handler: (actorId, args) => {
        const parts = String(args || '').split(' ');
        const targetActorId = Number.parseInt(parts[0].replace(/^0x/i, ''), 16);
        const reason = parts.slice(1).join(' ');
        if (!Number.isFinite(targetActorId)) {
          commands.sendNotification(actorId, 'Usage: /initiate <player#> <reason>');
          return;
        }
        logCombatInitiation(actorId, targetActorId, reason).catch(err => {
          console.error('[death-service] Falha ao registrar inicio de combate:', err.message);
          commands.sendNotification(actorId, 'Could not record the start of the conflict.');
        });
      }
    }
  ];
}

module.exports = {
  commandDefs,
  recoverOnLogin,
  reviveNow,
  initDeathService,
  rescueTarget,
  registerInteractions,
  bleedOut,
  executeRespawn,
  logDeathContext,
  logCombatInitiation,
  checkDamageSpike,
  cleanup,
  retireOnPermadeath,
  executeCharacter,
  logKiller,
  logCombatEpisode,
  isDowned: (characterId) => _downedPlayers.has(characterId),
  // Exposto só pra testes: evita depender de setTimeout real pra exercitar o fluxo.
  _handlePlayerDowned: handlePlayerDowned,
  _respawnCellDesc: respawnCellDesc,
  RESPAWN_CELL_FALLBACK,
  DOWNED_MS,
  _templeLocator: templeLocator,
  _enterDownedPose: enterDownedPose,
  _downedPlayers,
  _lastHealth,
  _wasDead,
  pollPlayersOnce,
  _killers
};
