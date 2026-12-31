const path = require('path');

// Como o SkyMP copia o arquivo de entrada para um diretorio temporario do Windows no boot,
// precisamos resolver o caminho original do gamemode de forma absoluta usando process.cwd().
const gamemodeDir = path.resolve(process.cwd(), '../gamemode');

// SkyMP re-runs this file when it changes on disk, after dropping every
// property and event source (core/reload-guard.js). Put them back and stop:
// the services from the first run are still the ones running.
// A missing file here must not stop the gamemode: no properties means no UI.
let reloadGuard = null;
try {
  reloadGuard = require(path.join(gamemodeDir, 'core', 'reload-guard'));
} catch (err) {
  console.error('[phase0] core/reload-guard.js could not be loaded; live reloads will drop UI properties:', err.message);
}
if (reloadGuard && typeof mp !== 'undefined') {
  if (reloadGuard.isReload()) {
    reloadGuard.restore();
    return;
  }
  reloadGuard.record(mp);
}

// Before every service: their timers are watched for steps that hold the server up.
try { require(path.join(gamemodeDir, 'core', 'slow-steps')).install(); } catch (err) { console.error('[phase0] core/slow-steps.js:', err.message); }

// ─────────────────────────────────────────────────────────────────────────────
// .env — PRECISA vir antes de qualquer outro require deste arquivo.
//
// Duas coisas leem process.env em tempo de *carregamento*, não de boot:
//   - core/module-registry.js decide o que ligar por process.env[ENABLE_*];
//   - core/server-options.js faz load() preguiçoso usando NODE_ENV, e
//     death-service/proximity-ranges chamam get() já no require.
// Carregar depois significaria ler o ambiente errado nos dois casos.
//
// Até 06/08/2026 NADA aqui carregava o arquivo: `dotenv` estava em
// dependencies, `.env.example` existia, CONTRIBUTING.md §1 e
// FASE_0_ROTEIRO.md mandavam preencher `skymp/gamemode/.env` — e quem lia
// esse arquivo era o `apps/web/server.js`, pra si mesmo. Resultado: todas as
// flags ENABLE_* chegavam indefinidas no registry e TODO módulo lab ficava
// desativado, sem erro nenhum. Ligar governança no .env simplesmente não
// fazia nada, e o log dizia "DESATIVADO (... =false ou não definido)".
//
// `quiet` evita o banner do dotenv no stdout do servidor; a ausência do
// arquivo não é erro (defaults valem), então o resultado não é checado.
//
// ⚠️ O caminho é ABSOLUTO, como todos os requires abaixo, e pelo mesmo motivo
// que o comentário no topo deste arquivo explica: o SkyMP copia ESTE arquivo
// para `%TEMP%\skymp5-server<random>\` e executa de lá. Um especificador nu
// (`require('dotenv')`) é resolvido a partir do diretório do arquivo em
// execução — o temp, que não tem `node_modules` — e o gamemode inteiro morre
// no boot com `Cannot find module 'dotenv'`.
//
// Isso aconteceu de verdade: a primeira versão desta linha usava a forma nua,
// passou nos 366 testes e no CI (que rodam a partir de `skymp/gamemode/`, onde
// a resolução funciona) e só apareceu ao subir o servidor pela primeira vez.
// É o exemplo mais limpo do que o cabeçalho do CI já dizia — "CI verde
// significa que não quebrou o que já era verificado, não que funciona em jogo".
//
// Nenhum outro require deste arquivo pode ser nu, pela mesma razão. Os módulos
// que ele carrega, sim: eles vivem em `skymp/gamemode/` e resolvem a partir de
// lá normalmente.
require(path.join(gamemodeDir, 'node_modules', 'dotenv'))
  .config({ path: path.join(gamemodeDir, '.env'), quiet: true });

// Names every server file that is not the current one. See core/file-check.js.
try {
  require(path.join(gamemodeDir, 'core', 'file-check')).report(path.dirname(gamemodeDir));
} catch (err) { console.error('[file-check] not done:', err.message); }

// Deleted bodies stay listed under their account; leave them out before
// the server's login spawn picks one. See core/stale-actor-filter.js.
require(path.join(gamemodeDir, 'core', 'stale-actor-filter')).install();

const db            = require(path.join(gamemodeDir, 'database'));
// The main-menu pick's body is listed first, so the login spawn loads it.
try {
  const menuPicks = require(path.join(gamemodeDir, 'core', 'menu-pick-bodies'));
  menuPicks.start(db);
  require(path.join(gamemodeDir, 'core', 'stale-actor-filter')).setPreferred(menuPicks.bodyFor);
} catch (err) { console.error('[menu-pick] not started:', err.message); }
const whitelist     = require(path.join(gamemodeDir, 'whitelist'));
const commands      = require(path.join(gamemodeDir, 'commands'));
const moduleRegistry = require(path.join(gamemodeDir, 'core', 'module-registry'));
const uiEventRouter  = require(path.join(gamemodeDir, 'core', 'ui-event-router'));
const browserModalQueue = require(path.join(gamemodeDir, 'core', 'browser-modal'));
const interactionRegistry = require(path.join(gamemodeDir, 'core', 'interaction-registry'));
const { createTargetResolvers } = require(path.join(gamemodeDir, 'core', 'interaction-targets'));
const { createInteractionService } = require(path.join(gamemodeDir, 'core', 'interaction-service'));
const actionPolicy   = require(path.join(gamemodeDir, 'core', 'action-policy'));
const admin          = require(path.join(gamemodeDir, 'admin-service'));
const { installUiEventGateway } = require(path.join(gamemodeDir, 'core', 'ui-event-gateway'));
const { installGraphicsSettings } = require(path.join(gamemodeDir, 'core', 'graphics-settings'));
const hostedNpcHealth = require(path.join(gamemodeDir, 'core', 'hosted-npc-health'));
const { createUiEventRateLimiter } = require(path.join(gamemodeDir, 'core', 'ui-event-rate-limiter'));
const { createConnectionMonitor } = require(path.join(gamemodeDir, 'core', 'connection-monitor'));
const { createRuntimeTelemetry } = require(path.join(gamemodeDir, 'core', 'runtime-telemetry'));
const serverOptions  = require(path.join(gamemodeDir, 'core', 'server-options'));
const governance    = require(path.join(gamemodeDir, 'governance-service'));
const marketStalls  = require(path.join(gamemodeDir, 'market-stalls-service'));
// custom stuffs
const playerPanel   = require(path.join(gamemodeDir, 'player-panel-service'));
const adminPanel    = require(path.join(gamemodeDir, 'admin-panel-service'));
const godMode       = require(path.join(gamemodeDir, 'god-mode-service'));
const staffDisguise = require(path.join(gamemodeDir, 'staff-disguise-service'));
const staffInvisible = require(path.join(gamemodeDir, 'invisible-service'));
const weather       = require(path.join(gamemodeDir, 'weather-service'));
// end of custom stuffs
const borders       = require(path.join(gamemodeDir, 'borders-service'));
const raceMenu      = require(path.join(gamemodeDir, 'race-menu-service'));
try { raceMenu.install(); } catch (err) { console.error('[racemenu] could not make its property:', err.message); }
let placeTeleport;
try {
  placeTeleport = require(path.join(gamemodeDir, 'place-teleport-service'));
} catch (err) {
  console.error('[phase0] place-teleport-service.js could not be loaded; /goto, /sendto and /places are off:', err.message);
  placeTeleport = { commandDefs: () => [] };
}
const deathService  = require(path.join(gamemodeDir, 'death-service'));
const professionService = require(path.join(gamemodeDir, 'profession-service'));
const environmentService = require(path.join(gamemodeDir, 'environment-service'));
const economyPhysicalSync = require(path.join(gamemodeDir, 'core', 'economy-physical-sync'));
const voipService   = require(path.join(gamemodeDir, 'voip-service'));
const voiceEndpoint = require(path.join(gamemodeDir, 'core', 'voice', 'voice-endpoint'));
const soulService   = require(path.join(gamemodeDir, 'soul-service'));
const nametagService = require(path.join(gamemodeDir, 'nametag-service'));
const titleService = require(path.join(gamemodeDir, 'title-service'));
const faunaCensus   = require(path.join(gamemodeDir, 'fauna-census'));
const corpseProbe   = require(path.join(gamemodeDir, 'corpse-probe'));
const tradeService  = require(path.join(gamemodeDir, 'trade-service'));
const sceneService = require(path.join(gamemodeDir, 'scene-service'));
const drawbridgeService = require(path.join(gamemodeDir, 'drawbridge-service'));
const payrollService = require(path.join(gamemodeDir, 'payroll-service'));
const activationEvents = require(path.join(gamemodeDir, 'core', 'activation-events'));
const depotService  = require(path.join(gamemodeDir, 'core', 'depot-service'));
const holdstoneService = require(path.join(gamemodeDir, 'holdstone-service'));
const skillsService = require(path.join(gamemodeDir, 'skills-service'));
const raceFormService = require(path.join(gamemodeDir, 'race-form-service'));
const skaalMagicService = require(path.join(gamemodeDir, 'skaal-magic-service'));
const gearGateService = require(path.join(gamemodeDir, 'gear-gate-service'));
const survivalService = require(path.join(gamemodeDir, 'survival-service'));
const crimeService  = require(path.join(gamemodeDir, 'core', 'crime-service'));
const interactionPromptService = require(path.join(gamemodeDir, 'core', 'interaction-prompt-service'));
const characterDashboardBridge = require(path.join(gamemodeDir, 'core', 'character-dashboard-bridge'));
const craftingService = require(path.join(gamemodeDir, 'crafting-service'));
const publicWorkService = require(path.join(gamemodeDir, 'public-work-service'));
const playerShortcutsService = require(path.join(gamemodeDir, 'core', 'player-shortcuts-service'));
const jobsService = require(path.join(gamemodeDir, 'jobs-service'));
const noticeBoardService = require(path.join(gamemodeDir, 'notice-board-service'));
const { verifyRuntimeCompatibility } = require(path.join(gamemodeDir, 'core', 'runtime-compatibility'));

console.log("[phase0] SkyMP Heavy RP gamemode loaded");
const runtimeCompatibility = verifyRuntimeCompatibility(mp);
console.log(`[phase0] load order efetiva verificada: ${runtimeCompatibility.loadOrder.join(', ')}`);

// ─────────────────────────────────────────────────────────────────────────────
// Registro de módulos
// Módulos CORE e LAB são registrados aqui.
// Módulos PARKED permanecem no disco mas não são registrados nem inicializados.
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Rate limiter da CEF
//
// Criado aqui, e não lá embaixo junto do gateway, porque dois consumidores
// precisam do MESMO contador: o `ui-event-gateway` (que vê todo evento) e o
// `interaction` (que aplica política própria a `interaction:query` e
// `interaction:execute`). Dois limitadores dariam dois orçamentos ao mesmo
// jogador e a soma não apareceria em nenhuma métrica.
//
// O teto global continua desligado por padrão — a disciplina de medir antes de
// limitar, que o `ui-event-rate-limiter.js` documenta, não mudou.
// ─────────────────────────────────────────────────────────────────────────────
const configuredRateLimit = Number(process.env.UI_EVENT_RATE_LIMIT_MAX_EVENTS);
const configuredRateWindow = Number(process.env.UI_EVENT_RATE_LIMIT_WINDOW_MS);
const configuredInteractionExecuteLimit = Number(process.env.INTERACTION_EXECUTE_RATE_LIMIT);
const uiEventRateLimiter = createUiEventRateLimiter({
  maxEvents: Number.isSafeInteger(configuredRateLimit) && configuredRateLimit > 0 ? configuredRateLimit : 0,
  windowMs: Number.isSafeInteger(configuredRateWindow) && configuredRateWindow > 0 ? configuredRateWindow : undefined,
  policies: Number.isSafeInteger(configuredInteractionExecuteLimit) && configuredInteractionExecuteLimit > 0
    ? { 'interaction:execute': { maxEvents: configuredInteractionExecuteLimit } }
    : {}
});

// CORE: Interaction Framework — o pipeline que separa "o cliente pediu" de
// "o servidor fez". Não tem gameplay nenhum: ele só existe para que outros
// módulos registrem ações contextuais sem que o core precise conhecê-los.
//
// Sobe cedo e sem dependências de propósito — os módulos que registram
// interações precisam dele PRONTO no `initialize()` deles, e a ordenação
// topológica do registry garante isso a partir do `dependencies: ['interaction']`
// que cada um declara.
// Ponte servidor→CEF. Um único canal (`browserModal`) pra qualquer módulo
// abrir ou atualizar uma tela — a CEF decide o que desenhar pelo `type`
// (`window.handleServerModal` em `skymp/ui/index.html`). Extraída aqui, e não
// deixada como arrow function só de `interactionService`, porque o Depot
// (Tarefa 10) precisa do mesmo canal pra abrir seu próprio painel.
function sendModal(actorId, type, data) {
  if (typeof mp === 'undefined') return;
  try {
    browserModalQueue.pushModal(actorId, type, data);
  } catch (err) {
    console.error('[ui] Falha ao enviar modal:', err.message);
  }
}

const interactionTargets = createTargetResolvers({ getCharacter: commands.getCharacterData });
const interactionService = createInteractionService({
  registry: interactionRegistry,
  targets: interactionTargets,
  getCharacter: commands.getCharacterData,
  actionPolicy,
  rateLimiter: uiEventRateLimiter,
  notify: commands.sendNotification,
  sendModal,
  // A permissão é resolvida por quem registrou a interação, via `canSee`. Este
  // adaptador existe para o caso `descriptor.permission`, que hoje só o staff
  // usa: cargo de governança depende de escopo e de plantão, e quem sabe disso
  // é o `governance-service`, não o core.
  checkPermission: async (actorId, permission) => ({
    allowed: admin.hasPermission(actorId, permission),
    reason: 'You are not authorized to do that.'
  }),
  audit: async (entrada) => {
    const alvo = entrada.target || {};
    await admin.auditLog(
      entrada.accountId || null,
      alvo.accountId || null,
      `interaction:${entrada.interactionId}`,
      `level=${entrada.level} outcome=${entrada.outcome} target=${alvo.id || '?'}` +
      `${entrada.distanceVerified ? '' : ' distancia=NAO_VERIFICADA'}` +
      `${entrada.detail ? ` detalhe=${String(entrada.detail).slice(0, 180)}` : ''}`
    );
  }
});

// `peek()` (Tarefa 11) precisa da MESMA instância acima — não pode montar a
// dele, senão o prompt calcularia contra um registry/canSee desalinhado do
// que a CEF de verdade vê.
interactionPromptService.configure({ interactionService, sendModal });

moduleRegistry.register({
  id: 'interaction',
  enabledBy: 'ENABLE_INTERACTION_FRAMEWORK',
  phase: 'core',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => {
    uiEventRouter.register('interaction', interactionService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('interaction');
  },
  healthCheck: () => uiEventRouter.list().includes('interaction')
});

// CORE: Limpeza de NPCs
moduleRegistry.register({
  id: 'npc-cleaner',
  enabledBy: 'ENABLE_NPC_CLEANER',
  phase: 'core',
  dependencies: [],
  commands: [],
  initialize: async () => {
    require(path.join(gamemodeDir, 'npc-cleaner')).startWorldCleaner();
  }
});

// CORE: NPC spawn filter — hostile creatures and hostile-faction NPCs stay,
// every peaceful NPC is disabled (never deleted). Needs `npcEnabled: true` in
// server-settings.json. Guide: docs/technical/NPC_SPAWN_FILTER.md
const npcSpawnFilter = require(path.join(gamemodeDir, 'npc-spawn-filter'));
moduleRegistry.register({
  id: 'npc-spawn-filter',
  enabledBy: 'ENABLE_NPC_SPAWN_FILTER',
  phase: 'core',
  dependencies: [],
  commands: npcSpawnFilter.commandDefs(),
  initialize: async () => {
    npcSpawnFilter.start();
    // Dead creatures/NPCs stay dead for NPC_RESPAWN_HOURS (default 6 h).
    require(path.join(gamemodeDir, 'core', 'npc-respawn-delay')).start();
    // Hunting pressure: over-hunted zones keep their wildlife away longer.
    await require(path.join(gamemodeDir, 'wildlife-service')).start();
    // Vampires, bosses and ambushes the server module leaves out of dungeons.
    await require(path.join(gamemodeDir, 'dungeon-spawns-service')).start();
    // Gates only a quest opened, levers that miss their gate, claws nobody can get.
    require(path.join(gamemodeDir, 'dungeon-doors-service')).start();
  },
  shutdown: async () => {
    require(path.join(gamemodeDir, 'dungeon-doors-service')).stop();
    require(path.join(gamemodeDir, 'dungeon-spawns-service')).stop();
    await require(path.join(gamemodeDir, 'wildlife-service')).stop();
    npcSpawnFilter.stop();
    require(path.join(gamemodeDir, 'core', 'npc-respawn-delay')).stop();
  }
});

// LAB: Serviço de morte — DOWNED com janela de socorro, penalidade e respawn
moduleRegistry.register({
  id: 'death',
  enabledBy: 'ENABLE_DEATH_SERVICE',
  phase: 'lab',
  // Fase 2 de PLAYER_ACTION_SHORTCUTS_PLAN.md: /rescue entra no menu [E].
  // Mesma dependência de boot-order que 'trade' já declara — registrar em
  // interactionRegistry não exige a instância de interactionService viva,
  // mas a convenção do projeto é declarar mesmo assim.
  dependencies: ['interaction'],
  commands: deathService.commandDefs(),
  initialize: async () => {
    deathService.initDeathService();
    deathService.registerInteractions();
  }
});

moduleRegistry.register({
  id: 'governance',
  enabledBy: 'ENABLE_GOVERNANCE_SERVICE',
  phase: 'lab',
  version: '1.1.0',
  // Registra as acoes da guarda no Interaction Framework durante o initialize,
  // entao o framework precisa estar pronto antes. A ordenacao topologica do
  // registry garante isso mesmo que este bloco mude de lugar no arquivo.
  dependencies: ['interaction'],
  // Consultada quando existe; nao impede o boot quando nao existe. Substitui a
  // leitura solta de `isEnabled('economy-regional')` no meio de uma funcao de
  // dominio.
  optionalDependencies: ['economy-regional'],
  commands: governance.commandDefs(),
  initialize: async () => {
    await governance.initGovernanceService();
    // O `uiEventRouter.register('governance', ...)` saiu em 13/08/2026 (as
    // unicas duas coisas que tratava viraram `interaction:*` no framework).
    // Voltou em 22/08 sob um prefixo NOVO e mais estreito — `search`, so
    // pros dois eventos que o modal de revista dispara (Fase 5 de
    // PLAYER_ACTION_SHORTCUTS_PLAN.md) — nao "tudo de governanca" de novo.
    uiEventRouter.register('search', governance.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('search');
    governance.shutdownGovernanceService();
  }
});

// LAB: Profession Core — só o núcleo (grant/revoke/rank/xp). Nenhuma
// profissão tem gameplay implementado ainda; ver core/profession-registry.js.
// As ações administrativas (`/setprofissao` etc.) ficam por conta do PR de
// Admin — este flag não controla se elas EXISTEM, controla se
// `profession-service.js` aceita executá-las e se o comando de jogador
// `/professions` é registrado.
moduleRegistry.register({
  id: 'profession',
  enabledBy: 'ENABLE_PROFESSION_SERVICE',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: professionService.commandDefs(),
  initialize: async () => {}
});

// LAB: Time Sync — relógio autoritativo do servidor (GameTime/TimeScale),
// heartbeat de correção de deriva, persistência entre restarts. Sem clima —
// ver docs/technical/ENVIRONMENT_WEATHER_SPIKE.md e o cabeçalho de
// environment-service.js.
moduleRegistry.register({
  id: 'environment',
  enabledBy: 'ENABLE_ENVIRONMENT_SERVICE',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: environmentService.commandDefs(),
  initialize: async () => {
    await environmentService.initialize();
  },
  shutdown: async () => {
    await environmentService.shutdown();
  },
  healthCheck: () => environmentService.healthCheck()
});

// LAB: Gold in the inventory (Gold001) and characters.gold are the same money,
// kept equal every few seconds (core/economy-physical-sync.js).
moduleRegistry.register({
  id: 'economy-physical-sync',
  enabledBy: 'ENABLE_ECONOMY_PHYSICAL_SYNC',
  phase: 'lab',
  version: '2.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => { economyPhysicalSync.getInstance().start(); },
  healthCheck: () => economyPhysicalSync.healthCheck()
});

moduleRegistry.register({
  id: 'market-stalls',
  enabledBy: 'ENABLE_MARKET_STALLS_SERVICE',
  phase: 'lab',
  version: '1.1.0',
  dependencies: ['governance', 'interaction'],
  // 'character-dashboard-bridge' é quem registra o resolvedor SELF que
  // stall.pack/stall.remove usam (Fase 3 de PLAYER_ACTION_SHORTCUTS_PLAN.md)
  // — OPCIONAL, não obrigatória: ela mora atrás de ENABLE_INTERACTION_PROMPT,
  // uma flag sem relação com barracas. Se tratasse como `dependencies`
  // (obrigatória), o módulo inteiro de barracas falharia ao boot pra quem
  // roda market-stalls sem o prompt `[E]` ligado — o resto da feature (
  // /stallplace, /stallbuy, tudo) não deveria depender disso.
  optionalDependencies: ['character-dashboard-bridge'],
  commands: marketStalls.commandDefs(),
  initialize: async () => {
    await marketStalls.initMarketStallsService();
  },
  shutdown: async () => {
    marketStalls.shutdownMarketStallsService();
  }
});

// LAB: Painel do jogador (status, governança, economia, social)
moduleRegistry.register({
  id: 'player-panel',
  enabledBy: 'ENABLE_PLAYER_PANEL_SERVICE',
  phase: 'lab',
  dependencies: ['governance'],
  commands: playerPanel.commandDefs(),
  initialize: async () => {
    await playerPanel.initPlayerPanelService();
    uiEventRouter.register('panel', playerPanel.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('panel');
    playerPanel.shutdownPlayerPanelService();
  }
});

// F8 admin panel (staff only): characters, items, creatures, players. Every
// action is permission-checked and audited on the server — see
// admin-panel-service.js. On by default: ENABLE_ADMIN_PANEL unset counts as
// true; set it to false to switch the panel off.
adminPanel.applyDefaultFlag(process.env);
moduleRegistry.register({
  id: 'admin-panel',
  enabledBy: adminPanel.FLAG,
  phase: 'lab',
  dependencies: [],
  // /god rides with the panel: same staff, and the Players tab toggles it.
  commands: [...adminPanel.commandDefs(), ...godMode.commandDefs(), ...placeTeleport.commandDefs(), ...borders.commandDefs(), ...raceMenu.commandDefs(), ...staffDisguise.commandDefs(), ...staffInvisible.commandDefs()],
  initialize: async () => {
	  //init custom start
    adminPanel.initAdminPanelService();
    godMode.initialize();
    staffDisguise.initialize();
    weather.initWeatherService();
	//init custom end
    await borders.initialize();
    uiEventRouter.register('admin', adminPanel.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('admin');
    adminPanel.shutdownAdminPanelService();
	//custom shutdown stuff
    godMode.shutdown();
    borders.shutdown();
    raceMenu.shutdown();
    staffDisguise.shutdown();
    weather.shutdownWeatherService();
	//end custom shutdown stuff
  },
  healthCheck: () => uiEventRouter.list().includes('admin')
});

// LAB: ponte SELF → /panel (Tarefa 11, objetivo 3). Zero UI nova — ver
// cabeçalho de `character-dashboard-bridge.js`. Depende de `player-panel`
// (é o `openPanel` dele que a interação chama) e de `interaction` (registra
// o resolvedor de `TARGET_TYPES.SELF`).
moduleRegistry.register({
  id: 'character-dashboard-bridge',
  enabledBy: 'ENABLE_INTERACTION_PROMPT',
  phase: 'lab',
  dependencies: ['interaction', 'player-panel'],
  commands: [],
  initialize: async () => {
    characterDashboardBridge.registerInteractions({ targets: interactionTargets, openPanel: playerPanel.openPanel });
  }
});

// LAB: Afinidade da Alma — sinais, marcas e árvore de transformação.
//
// Desligado por padrão, como todo lab. Duas coisas precisam estar no `.env`
// antes de ligar: `ENABLE_SOUL_SERVICE=true` e `SOUL_SECRET`. Sem o segredo o
// módulo **falha no boot de propósito** — derivar alma com segredo vazio deixaria
// qualquer pessoa recalcular a alma de qualquer personagem a partir da ficha, que
// é pública no painel, e o estrago seria permanente porque a alma é congelada no
// primeiro spawn.
//
// ⚠️ Confirmado por teste automatizado, não confirmado em sessão real — igual a
// hit-events/espm/safe-zones. O que só o cliente prova está na Etapa 9.4 do
// FASE_0_ROTEIRO.md e não foi executado.
moduleRegistry.register({
  id: 'soul',
  enabledBy: 'ENABLE_SOUL_SERVICE',
  phase: 'lab',
  dependencies: [],
  commands: soulService.commandDefs(),
  initialize: async () => {
    await soulService.initSoulService();
  },
  shutdown: async () => {
    soulService.shutdownSoulService();
  }
});

// LAB: Voz por proximidade (opt-in via /voice — ver voip-service.js)
//
// `VOICE_BACKEND` escolhe o transporte e **não** liga o módulo — quem liga
// continua sendo `ENABLE_VOIP_SERVICE`. São duas perguntas distintas ("tem voz
// neste servidor?" e "por onde ela passa?"), e juntá-las numa flag só faria
// trocar de transporte parecer que desliga a voz.
//
// Hoje só `legacy` tem implementação; ver `core/voice/voice-endpoint.js` e
// `docs/technical/SKYVOICE_LIVEKIT_AUDIT.md`.
moduleRegistry.register({
  id: 'voip',
  enabledBy: 'ENABLE_VOIP_SERVICE',
  phase: 'lab',
  dependencies: [],
  commands: voipService.commandDefs(),
  initialize: async () => {
    const voice = voiceEndpoint.describeBackend();
    console.log(
      `[voip] VOICE_BACKEND=${voice.backend} ` +
      `(endpoints: ${voice.endpoints.join(', ')}; relay no servidor de jogo: ` +
      `${voice.relaysAudioThroughGameServer ? 'sim' : 'não'})`
    );

    // Dizer em voz alta em vez de falhar: um servidor que sobe mudo por causa
    // de uma flag é pior de diagnosticar do que um que sobe avisando que a voz
    // não vai sair. O caminho legado continua atendendo quem não configurou.
    if (voiceEndpoint.hasUnimplementedEndpoint()) {
      console.warn(
        `[voip] ⚠️  O backend '${voice.backend}' inclui endpoint sem implementação. ` +
        `Nenhum áudio será capturado por esse caminho — ver ` +
        `docs/technical/SKYVOICE_LIVEKIT_AUDIT.md §14.`
      );
    }

    voipService.startVoipServer();
  }
});

// Names and titles: each player sees others as "Stranger", "(Title)",
// "(Title) Name" or "Name", shown by the game's own crosshair name and by the
// look prompt. See nametag-service.js and title-service.js.
moduleRegistry.register({
  id: 'nametag',
  enabledBy: 'ENABLE_NAMETAG_SERVICE',
  phase: 'lab',
  dependencies: [],
  commands: titleService.commandDefs(),
  initialize: async () => {
    titleService.initialize();
    nametagService.initNametagService();
  },
  shutdown: async () => {
    nametagService.shutdownNametagService();
    titleService.shutdown();
  }
});

// LAB: Prompt de interação `[E]` com FormID exato sob a mira. O cliente apenas
// sugere a referência; servidor resolve tipo, alcance, ação e permissão pelo
// Interaction Framework. Não há fallback para o alvo mais próximo.
moduleRegistry.register({
  id: 'interaction-prompt',
  enabledBy: 'ENABLE_INTERACTION_PROMPT',
  phase: 'lab',
  dependencies: ['interaction'],
  commands: [],
  initialize: async () => {
    interactionPromptService.initInteractionPromptService();
  },
  shutdown: async () => {
    interactionPromptService.shutdownInteractionPromptService();
  }
});

// LAB: Tecla `F2` abre o `/panel` (ver docs/technical/PLAYER_SHORTCUTS_AUDIT.md
// §1). Flag própria — não depende de `interaction-prompt` nem de `voip`, só
// reusa o mesmo padrão de tick+guarda que os dois já provaram. Ver
// `core/player-shortcuts-service.js` pro porquê de um módulo à parte.
moduleRegistry.register({
  id: 'player-shortcuts',
  enabledBy: 'ENABLE_PLAYER_SHORTCUTS',
  phase: 'lab',
  dependencies: [],
  commands: [],
  initialize: async () => {
    playerShortcutsService.initPlayerShortcutsService();
    // Aba Controls do painel: keybinds:get / keybinds:set / keybinds:reset.
    uiEventRouter.register('keybinds', playerShortcutsService.handleUiEvent);
    uiEventRouter.register('chat', playerShortcutsService.handleChatUiEvent);
    uiEventRouter.register('ui', playerShortcutsService.handleFocusUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('keybinds');
    uiEventRouter.unregister('chat');
    uiEventRouter.unregister('ui');
    playerShortcutsService.shutdownPlayerShortcutsService();
  }
});

// LAB: Instrumentos de observação da Fase 0 para a questão de mobs hostis.
//
// Não são mecânica e não viram mecânica. São as Peças 1 e 2 da §16 do
// `docs/technical/HOSTILE_MOB_ACTIVATION_DECISION.md`, cuja ordem é
// deliberadamente anti-intuitiva: **as duas primeiras peças não são a feature**,
// são as perguntas cuja resposta decide se a feature existe. Protocolo de uso em
// `docs/technical/FAUNA_CENSUS_PROTOCOL.md`.
//
// Ficam desligados por padrão como todo lab, e devem voltar a `false` ao fim da
// sessão de observação — não há motivo para um servidor em operação carregar um
// comando que escreve no inventário de um ator.
moduleRegistry.register({
  id: 'fauna-census',
  enabledBy: 'ENABLE_FAUNA_CENSUS',
  phase: 'lab',
  dependencies: [],
  commands: faunaCensus.commandDefs(),
  initialize: async () => {
    faunaCensus.initFaunaCensus();
  }
});

// ⚠️ Este ESCREVE: esvazia o inventário do ator sondado para provar que a
// escrita funciona, e restaura em seguida. Recusa qualquer ator de jogador, por
// duas checagens independentes. Flag própria, separada do censo de propósito —
// ligar a observação inofensiva não pode ligar a que mexe em inventário.
moduleRegistry.register({
  id: 'corpse-probe',
  enabledBy: 'ENABLE_CORPSE_PROBE',
  phase: 'lab',
  dependencies: [],
  commands: corpseProbe.commandDefs(),
  initialize: async () => {
    corpseProbe.initCorpseProbe();
  }
});

// Trading between players: invite (E on a player, the interaction menu or
// /trade), then the trade menu (ui/trade-panel.js) with items from the real
// inventory and gold, lock then accept, one transaction for the swap, every
// finished trade in trade_log (migration-v66).
moduleRegistry.register({
  id: 'trade',
  enabledBy: 'ENABLE_TRADE_SERVICE',
  phase: 'lab',
  version: '3.0.0',
  dependencies: ['interaction'],
  commands: tradeService.commandDefs(),
  initialize: async () => {
    tradeService.registerInteractions();
    tradeService.initialize();
    // A desconexão precisa derrubar a sessão do lado que ficou — senão o
    // outro fica preso numa troca com um ausente até o TTL. O gancho é
    // assinado aqui, e não no `commands.js`, para que ele não conheça um
    // módulo que pode estar desligado.
    commands.onCharacterRemoved(tradeService.onDisconnect);
    uiEventRouter.register('trade', tradeService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('trade');
    tradeService.sweep();
  }
});

// Scenes players set in the world (F3): a title over the spot, the full text
// in the scenes menu (ui/scenes-panel.js). world_scenes, migration-v67.
moduleRegistry.register({
  id: 'scenes',
  enabledBy: 'ENABLE_SCENES',
  phase: 'lab',
  version: '1.0.0',
  commands: sceneService.commandDefs(),
  initialize: async () => {
    await sceneService.initialize();
    commands.onCharacterRemoved(sceneService.onDisconnect);
    uiEventRouter.register('scene', sceneService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('scene');
    sceneService.shutdown();
  }
});

// Business ledgers (E on a Business Ledger, ui/ledger-panel.js): owners and
// hold leaders hire staff at an hourly wage paid from a strongbox; staff clock
// in and out there. business_books/employees/shifts, migration-v68.
moduleRegistry.register({
  id: 'payroll',
  enabledBy: 'ENABLE_PAYROLL',
  phase: 'lab',
  version: '1.0.0',
  initialize: async () => {
    await payrollService.initialize();
    commands.onCharacterRemoved(payrollService.onDisconnect);
    activationEvents.subscribe('payroll', payrollService.handleActivation);
    uiEventRouter.register('ledger', payrollService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('ledger');
    activationEvents.unsubscribe('payroll');
    payrollService.shutdown();
  }
});

// The Whiterun drawbridge: two levers by the gate raise and lower it for everyone.
moduleRegistry.register({
  id: 'drawbridge',
  enabledBy: 'ENABLE_DRAWBRIDGE',
  phase: 'lab',
  version: '1.0.0',
  initialize: async () => {
    drawbridgeService.initialize();
    commands.onCharacterRemoved(drawbridgeService.onDisconnect);
    activationEvents.subscribe('drawbridge', drawbridgeService.handleActivation);
  },
  shutdown: async () => {
    activationEvents.unsubscribe('drawbridge');
    drawbridgeService.shutdown();
  }
});

// LAB: Depot — armazenamento regional de itens (por hold, não teletransporta
// entre cidades). Sem checagem de combate (nenhum sinal ao vivo existe no
// projeto — ver o cabeçalho de core/depot-service.js) e sem reserva de ouro
// nova (characters.gold já é global). Primeiro consumidor real de
// TARGET_TYPES.OBJECT no Interaction Framework além do Minerador.
moduleRegistry.register({
  id: 'depot',
  enabledBy: 'ENABLE_DEPOT_SERVICE',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['interaction'],
  commands: depotService.commandDefs(),
  initialize: async () => {
    depotService.registerInteractions({ sendModal });
    depotService.registerPhysicalAnchors();
    uiEventRouter.register('depot', (actorId, uiEvent) => depotService.handleUiEvent(actorId, uiEvent));
  }
});

// Holdstones, hold ranks, parcels and door/container locks
// (migration-v33-holdstones-parcels.sql, docs/gameplay/HOLDSTONES_AND_PARCELS.md).
// The stone is a physical anchor: E opens the hold menu via 'interaction-prompt'.
// LAB: Survival needs (hunger, exhaustion, cold), tracked and shown with
// /needs. No penalties yet. Cold comes from the vanilla map regions Survival
// Mode uses (data/survival-data.json). See survival-service.js.
moduleRegistry.register({
  id: 'survival',
  enabledBy: 'ENABLE_SURVIVAL_NEEDS',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  optionalDependencies: ['environment'],
  commands: survivalService.commandDefs(),
  initialize: async () => { await survivalService.initialize(); },
  healthCheck: () => survivalService.healthCheck()
});

// Locks hook mp.onActivate through core/activation-events.js and work even
// without the prompt; the parceling tool menu needs the prompt to open.
moduleRegistry.register({
  id: 'holdstones',
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  // Locks must not depend on the menu framework being on: both are optional.
  dependencies: [],
  optionalDependencies: ['interaction', 'interaction-prompt'],
  commands: holdstoneService.commandDefs(),
  initialize: async () => {
    await holdstoneService.initialize({
      sendModal,
      openInteractionMenu: (actorId, targetFormId) => {
        interactionPromptService.handleClientEvent(actorId, { kind: 'inspect', targetFormId })
          .catch(err => console.error('[holdstones] parcel tool menu failed:', err.message));
      }
    });
    uiEventRouter.register('holdstone', holdstoneService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('holdstone');
    holdstoneService.shutdown();
  }
});

// The Council of High Hrothgar (council-service.js, OATHBOUND RP Design phase 1):
// summons from the High Hrothgar stone, /answer and /return, Council-granted
// shouts kept per character. Titles live in holdstone-service.js.
const councilService = require(path.join(gamemodeDir, 'council-service'));
moduleRegistry.register({
  id: 'council',
  enabledBy: 'ENABLE_COUNCIL',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  optionalDependencies: ['holdstones'],
  commands: councilService.commandDefs(),
  initialize: async () => { await councilService.initialize(); },
  shutdown: async () => { councilService.shutdown(); }
});

// One sky (sky-service.js): the server's clock and weather class for every
// player, in place of each PC's own clock and each game's own weather roll.
const skyService = require(path.join(gamemodeDir, 'sky-service'));
moduleRegistry.register({
  id: 'sky',
  enabledBy: 'ENABLE_SKY',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: skyService.commandDefs(),
  initialize: async () => { skyService.initialize(); },
  shutdown: async () => { skyService.shutdown(); }
});

// Look-at keys (look-keys-service.js): E trade / I introduce / G group on
// players; E open / G lock on doors (G only with parcel access). Groups show
// members within ~100 m on the compass.
const lookKeysService = require(path.join(gamemodeDir, 'look-keys-service'));
moduleRegistry.register({
  id: 'look-keys',
  enabledBy: 'ENABLE_LOOK_KEYS',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  optionalDependencies: ['holdstones', 'trade'],
  commands: lookKeysService.commandDefs(),
  initialize: async () => {
    lookKeysService.configure({
      holdstones: holdstoneService,
      trade: tradeService,
      nameOf: nametagService.labelBetween,
      // Scars the target chose to show (soul-service.js), under their name.
      scarsOf: (targetActorId) => {
        if (!moduleRegistry.isEnabled('soul')) return [];
        const target = commands.getActiveCharacterData(targetActorId);
        return target ? soulService.visibleScarTexts(target.characterId) : [];
      },
      isStaff: (actorId) => { try { return Boolean(require(path.join(gamemodeDir, 'admin-service')).getRole(actorId)); } catch { return false; } },
      // K on a player opens the interaction menu (guards: Cuff, Fine, Jail...).
      playerActions: {
        count: (actorId, targetId) => interactionPromptService.countPlayerActions(actorId, targetId),
        open: (actorId, targetId) => interactionPromptService.openPlayerMenu(actorId, targetId)
      }
    });
    lookKeysService.initialize();
  },
  shutdown: async () => { lookKeysService.shutdown(); }
});

// Skills, attributes and soul level (migration-v36-skills-progression.sql).
// Tiers Novice 1-19 … Master 80-99, Legendary 100 staff-only; F3 menu;
// re-applies perks, skill levels and mirrored mod perks/spells (Mundus,
// Pilgrim — SKILLS_TRACKED_PLUGINS) on the player's client at every login.
// See skills-service.js and core/skills.js.
moduleRegistry.register({
  id: skillsService.MODULE_ID,
  enabledBy: skillsService.FLAG,
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: skillsService.commandDefs(),
  initialize: async () => {
    await skillsService.initialize();
    uiEventRouter.register('skills', skillsService.handleUiEvent);
    gearGateService.initialize();
    raceFormService.initialize();
  },
  shutdown: async () => {
    uiEventRouter.unregister('skills');
    raceFormService.shutdown();
    gearGateService.shutdown();
    skillsService.shutdown();
  }
});

// Skaal magic: Triumvirate's shaman spells, held by the Shaman of Skaal Village
// and taught between players (migration-v53-skaal-magic.sql). Shamanism caps:
// Shaman 99, Skaal kin 39, outsiders Novice. See skaal-magic-service.js.
moduleRegistry.register({
  id: skaalMagicService.MODULE_ID,
  enabledBy: skillsService.FLAG,
  phase: 'lab',
  version: '1.0.0',
  dependencies: [skillsService.MODULE_ID, 'holdstones'],
  commands: skaalMagicService.commandDefs(),
  initialize: async () => {
    skaalMagicService.initialize();
  },
  shutdown: async () => {
    skaalMagicService.shutdown();
  }
});

// Spell effects everyone sees the same way: the server reports each spell hit
// (onSpellHit), every game around shows its shader, and the game that
// controls the target applies paralysis, slows, calm and fear.
const magicEffectsService = require(path.join(gamemodeDir, 'magic-effects-service'));
moduleRegistry.register({
  id: magicEffectsService.MODULE_ID,
  enabledBy: skillsService.FLAG,
  phase: 'lab',
  version: '1.0.0',
  dependencies: [skillsService.MODULE_ID],
  commands: [],
  initialize: async () => {
    magicEffectsService.initialize();
  },
  shutdown: async () => {
    magicEffectsService.shutdown();
  }
});

// Summons everyone sees (summon-service.js): a summon spell makes the
// creature as a server actor that the caster's game runs.
const summonService = require(path.join(gamemodeDir, 'summon-service'));
moduleRegistry.register({
  id: summonService.MODULE_ID,
  enabledBy: skillsService.FLAG,
  phase: 'lab',
  version: '1.0.0',
  dependencies: [skillsService.MODULE_ID],
  commands: summonService.commandDefs(),
  initialize: async () => {
    summonService.initialize();
  },
  shutdown: async () => {
    summonService.shutdown();
  }
});

// Discovered map markers stay with the character across relogs
// (migration-v54-map-markers.sql). See map-markers-service.js.
const mapMarkersService = require(path.join(gamemodeDir, 'map-markers-service'));
moduleRegistry.register({
  id: mapMarkersService.MODULE_ID,
  enabledBy: skillsService.FLAG,
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => {
    mapMarkersService.initialize();
  },
  shutdown: async () => {
    mapMarkersService.shutdown();
  }
});

// The Hall of Order: new characters start there and leave by its portal to an
// open hold (migration-v69-tutorial-hall.sql). See tutorial-service.js.
const tutorialService = require(path.join(gamemodeDir, 'tutorial-service'));
moduleRegistry.register({
  id: tutorialService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => {
    tutorialService.initialize();
    uiEventRouter.register('tutorial', tutorialService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('tutorial');
    tutorialService.shutdown();
  }
});

// Item skills and tiers staff change in game (F8, Skills & tiers). See item-rules-service.js.
const itemRulesService = require(path.join(gamemodeDir, 'item-rules-service'));
moduleRegistry.register({
  id: itemRulesService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: () => itemRulesService.initialize(),
  shutdown: async () => {
    itemRulesService.shutdown();
  }
});

// Chopping blocks (minigame, needs an axe) and sawmills. See woodcutting-service.js.
const woodcuttingService = require(path.join(gamemodeDir, 'woodcutting-service'));
moduleRegistry.register({
  id: woodcuttingService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => {
    await woodcuttingService.initialize();
    uiEventRouter.register('woodcutting', woodcuttingService.handleUiEvent);
  },
  shutdown: async () => {
    woodcuttingService.shutdown();
  }
});

// Tamed animals, milking, riding and stables. See beast-tamer-service.js.
const beastTamerService = require(path.join(gamemodeDir, 'beast-tamer-service'));
moduleRegistry.register({
  id: beastTamerService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [...beastTamerService.commandDefs(), ...require(path.join(gamemodeDir, 'horse-service')).commandDefs()],
  initialize: async () => {
    await beastTamerService.initialize();
    uiEventRouter.register('animals', beastTamerService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('animals');
    await beastTamerService.shutdown();
  }
});

// Ore veins (minigame, needs a pickaxe). See mining-service.js.
const miningService = require(path.join(gamemodeDir, 'mining-service'));
moduleRegistry.register({
  id: miningService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => {
    await miningService.initialize();
    uiEventRouter.register('mining', miningService.handleUiEvent);
  },
  shutdown: async () => {
    miningService.shutdown();
  }
});

// Fishing at the fishing supplies, by Skyrim's own odds (needs a rod). See fishing-service.js.
const fishingService = require(path.join(gamemodeDir, 'fishing-service'));
moduleRegistry.register({
  id: fishingService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => { fishingService.initialize(); },
  shutdown: async () => { fishingService.shutdown(); }
});

// Damage numbers on training dummies. See training-dummy-service.js.
const trainingDummyService = require(path.join(gamemodeDir, 'training-dummy-service'));
moduleRegistry.register({
  id: trainingDummyService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => { trainingDummyService.initialize(); },
  shutdown: async () => { trainingDummyService.shutdown(); }
});

// Gear wear, repair and improvement at grindstones and armor workbenches, and
// the gear loot never gives. See gear-care-service.js.
const gearCareService = require(path.join(gamemodeDir, 'gear-care-service'));
moduleRegistry.register({
  id: gearCareService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: () => gearCareService.initialize(),
  shutdown: async () => {
    gearCareService.shutdown();
  }
});

// Lying down on beds and bedrolls, benches with room for more than one.
// See furniture-service.js.
const furnitureService = require(path.join(gamemodeDir, 'furniture-service'));
moduleRegistry.register({
  id: furnitureService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: () => furnitureService.initialize(),
  shutdown: async () => {
    furnitureService.shutdown();
  }
});

// E on a book opens it where it lies. See book-reading-service.js.
const bookReadingService = require(path.join(gamemodeDir, 'book-reading-service'));
moduleRegistry.register({
  id: bookReadingService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: () => bookReadingService.initialize(),
  shutdown: async () => {
    bookReadingService.shutdown();
  }
});

// Repair sites placed in the Creation Kit, and each hold's weekly upkeep
// (migration-v55-hold-repairs.sql). See hold-repair-service.js.
const holdRepairService = require(path.join(gamemodeDir, 'hold-repair-service'));
moduleRegistry.register({
  id: holdRepairService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones'],
  commands: holdRepairService.commandDefs(),
  initialize: async () => {
    await holdRepairService.initialize();
  },
  shutdown: async () => {
    holdRepairService.shutdown();
  }
});

// Parceled doors and containers: no vanilla lock in the way of the parcel key,
// door destinations hidden, the owner's sign on their doors (migration v59).
// See parcel-doors-service.js.
const parcelDoorsService = require(path.join(gamemodeDir, 'parcel-doors-service'));
moduleRegistry.register({
  id: parcelDoorsService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones'],
  commands: parcelDoorsService.commandDefs(),
  initialize: async () => {
    parcelDoorsService.initialize();
  },
  shutdown: async () => {
    parcelDoorsService.shutdown();
  }
});

// A hold's law at its stone: taxes, laws, bounties, banishment, alliances,
// guards on duty, escorts and jails (migration-v57-hold-law.sql).
// See hold-law-service.js.
const holdLawService = require(path.join(gamemodeDir, 'hold-law-service'));
moduleRegistry.register({
  id: holdLawService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones'],
  commands: holdLawService.commandDefs(),
  initialize: async () => {
    await holdLawService.initialize({ sendModal });
    uiEventRouter.register('cuff', holdLawService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('cuff');
    holdLawService.shutdown();
  }
});

// Owned world items are theft (a bounty in the hold), and plants need Alchemy.
// See world-theft-service.js.
const worldTheftService = require(path.join(gamemodeDir, 'world-theft-service'));
moduleRegistry.register({
  id: 'world-theft',
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [holdLawService.MODULE_ID],
  initialize: async () => {
    worldTheftService.initialize();
    commands.onCharacterRemoved((actorId) => worldTheftService.forget(actorId));
  },
  shutdown: async () => { worldTheftService.shutdown(); }
});

// Warhammers and battleaxes break locked doors and chests open, 10% a swing,
// for an hour; a parcel's by its lock's tier. See door-break-service.js.
const doorBreakService = require(path.join(gamemodeDir, 'door-break-service'));
moduleRegistry.register({
  id: doorBreakService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones'],
  initialize: async () => {
    doorBreakService.initialize();
    commands.onCharacterRemoved((actorId) => doorBreakService.forget(actorId));
  },
  shutdown: async () => { doorBreakService.shutdown(); }
});

// Locked doors and chests, and picking them with Stealth. See lockpicking-service.js.
const lockpickingService = require(path.join(gamemodeDir, 'lockpicking-service'));
moduleRegistry.register({
  id: lockpickingService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones', doorBreakService.MODULE_ID],
  commands: [],
  initialize: async () => {
    lockpickingService.initialize();
    uiEventRouter.register('lockpicking', lockpickingService.handleUiEvent);
    commands.onCharacterRemoved((actorId) => lockpickingService.forget(actorId));
  },
  shutdown: async () => {
    uiEventRouter.unregister('lockpicking');
    lockpickingService.shutdown();
  }
});

// Tomes out of loot, rare Novice finds, who can read them, and who writes them. See spell-tomes-service.js.
const spellTomesService = require(path.join(gamemodeDir, 'spell-tomes-service'));
moduleRegistry.register({
  id: spellTomesService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones', doorBreakService.MODULE_ID],
  commands: spellTomesService.commandDefs(),
  initialize: async () => {
    await spellTomesService.initialize();
    uiEventRouter.register('scribe', spellTomesService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('scribe');
    spellTomesService.shutdown();
  }
});

// Notes and books players write, and ravens. See written-texts-service.js.
const writtenTextsService = require(path.join(gamemodeDir, 'written-texts-service'));
moduleRegistry.register({
  id: writtenTextsService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones', spellTomesService.MODULE_ID],
  initialize: async () => {
    await writtenTextsService.initialize();
    uiEventRouter.register('texts', writtenTextsService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('texts');
    writtenTextsService.shutdown();
  }
});

// What is made and learned at the enchanting table. See enchanting-service.js.
const enchantingService = require(path.join(gamemodeDir, 'enchanting-service'));
moduleRegistry.register({
  id: enchantingService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [spellTomesService.MODULE_ID],
  initialize: async () => { await enchantingService.initialize(); },
  shutdown: async () => { enchantingService.shutdown(); }
});

// Injuries players choose, and treating them. See first-aid-service.js.
// Loaded when it starts: a file left out of an upload turns off this module
// alone, not the whole gamemode and every menu with it.
let firstAidService = null;
moduleRegistry.register({
  id: 'firstaid',
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['interaction'],
  initialize: async () => {
    firstAidService = require(path.join(gamemodeDir, 'first-aid-service'));
    await firstAidService.initialize();
  },
  shutdown: async () => { if (firstAidService) firstAidService.shutdown(); }
});

// Potions and poisons mixed at the alchemy lab. See mixing-service.js.
let mixingService = null;
moduleRegistry.register({
  id: 'mixing',
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  initialize: async () => {
    mixingService = require(path.join(gamemodeDir, 'mixing-service'));
    await mixingService.initialize();
  },
  shutdown: async () => { if (mixingService) mixingService.shutdown(); }
});

// Poison put on a weapon. See poison-service.js.
const poisonService = require(path.join(gamemodeDir, 'poison-service'));
moduleRegistry.register({
  id: poisonService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  initialize: async () => { poisonService.initialize(); },
  shutdown: async () => { poisonService.shutdown(); }
});

// Favorites and number keys stay with the character. See favorites-service.js.
const favoritesService = require(path.join(gamemodeDir, 'favorites-service'));
moduleRegistry.register({
  id: favoritesService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  initialize: async () => { favoritesService.initialize(); },
  shutdown: async () => { favoritesService.shutdown(); }
});

// Praying at a shrine gives its blessing (vanilla, Dragonborn, Pilgrim).
// See shrine-service.js.
const shrineService = require(path.join(gamemodeDir, 'shrine-service'));
moduleRegistry.register({
  id: shrineService.MODULE_ID,
  enabledBy: skillsService.FLAG,
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: [],
  initialize: async () => {
    await shrineService.initialize();
  },
  shutdown: async () => {
    shrineService.shutdown();
  }
});

// LAB: Crime & Proveniência (Tarefa 12 fundação + Tarefa 13 interações,
// 21/08/2026). `interaction` é dependência OBRIGATÓRIA agora — `crime.surrender`
// e `crime.rob` precisam do framework de pé pra se registrar. `depot`
// continua OPCIONAL: sem ele a restituição fica pendente na varredura em vez
// de impedir o boot do módulo (ver core/crime-service.js, cabeçalho).
moduleRegistry.register({
  id: 'crime',
  enabledBy: 'ENABLE_CRIME_SYSTEM',
  phase: 'lab',
  version: '1.1.0',
  dependencies: ['interaction'],
  optionalDependencies: ['depot'],
  initialize: async () => {
    commands.onCharacterRemoved(crimeService.onCharacterDisconnected);
    crimeService.initSweepTimer();
    crimeService.registerInteractions();
  },
  shutdown: async () => {
    crimeService.stopSweepTimer();
  }
});

// LAB: Crafting Modular — receitas de forja/cozinha/curtume/encantamento com
// gate opcional de profissão/rank (migration-v23-crafting-profession-gate.sql,
// checado dentro de `craftItem`, ao contrário de `requires_perk` que fica sem
// uso — ver o cabeçalho de crafting-service.js). Nenhuma receita cadastrada
// hoje tem `required_profession`; é a staff que amarra via `/addrecipe`.
// Estação em si continua sem checagem de proximidade real — ver §5 de
// docs/gameplay/CRAFTING_SYSTEM.md. Nunca rodou num servidor com gente
// dentro. Reativado em 20/08/2026.
moduleRegistry.register({
  id: 'crafting',
  enabledBy: 'ENABLE_CRAFTING_SERVICE',
  phase: 'lab',
  version: '2.0.0',
  dependencies: ['interaction'],
  optionalDependencies: ['profession', 'interaction-prompt'],
  commands: craftingService.commandDefs(),
  initialize: async () => {
    craftingService.registerInteractions();
    await craftingService.registerPhysicalAnchors();
  }
});

// LAB: piso econômico sem profissão. Só sobe com um arquivo de rotas reais
// (`public-work.<env>.json`); ausência ou FormDesc não resolvido falha fechado.
moduleRegistry.register({
  id: 'public-work',
  enabledBy: 'ENABLE_PUBLIC_WORK_SERVICE',
  phase: 'lab',
  version: '0.1.0',
  dependencies: ['interaction', 'interaction-prompt'],
  commands: [],
  initialize: async () => publicWorkService.initialize(),
  shutdown: async () => publicWorkService.shutdown(),
  healthCheck: () => publicWorkService.healthCheck()
});

// LAB: Trabalhos livres (bicos) — coleta de lenha/minério/peixe sem profissão
// fixa. Migrado para o transaction-service (ledger completo, ver
// jobs-service.js), mas nasce desligado como todo lab: nunca rodou num
// servidor com gente dentro. Reativado em 20/08/2026 — ver
// docs/technical/PARKED_SERVICES_DECISION.md §7.3 para o defeito original que
// motivou deixar parado, e o cabeçalho de jobs-service.js para a correção.
moduleRegistry.register({
  id: 'jobs',
  enabledBy: 'ENABLE_JOBS_SERVICE',
  phase: 'lab',
  version: '1.0.0',
  dependencies: [],
  commands: jobsService.commandDefs(),
  initialize: async () => {}
});

// Contracts between players, on notice boards. See notice-board-service.js and contracts-service.js.
moduleRegistry.register({
  id: noticeBoardService.MODULE_ID,
  enabledBy: 'ENABLE_HOLDSTONES',
  phase: 'lab',
  version: '1.0.0',
  dependencies: ['holdstones'],
  commands: noticeBoardService.commandDefs(),
  initialize: async () => {
    await noticeBoardService.initialize();
    uiEventRouter.register('board', noticeBoardService.handleUiEvent);
  },
  shutdown: async () => {
    uiEventRouter.unregister('board');
    noticeBoardService.shutdown();
  }
});

// PARKED — Existem no disco e NÃO são registrados até passarem por reengenharia:
// - economy-regional  (ENABLE_REGIONAL_ECONOMY)
// - housing-service   (ENABLE_HOUSING)
//
// APAGADOS em 06/08/2026 (ver docs/technical/PARKED_SERVICES_DECISION.md):
// - economy-service   Mexia em ouro com UPDATE solto, sem transação nem ledger.
//                     `transfer` fazia removeGold + addGold sem transação: se a
//                     segunda falhasse, o ouro sumia. Seis módulos o importavam,
//                     então reativar qualquer um traria a economia insegura
//                     junto, contornando o core/transaction-service em silêncio.
//                     Os que ficaram foram migrados pro transaction-service.
// - justice-service   Cada função tinha equivalente melhor no governance-service
//                     (que tem alcance, plantão, auditoria e permissões nomeadas).
//                     Duas fontes de verdade sobre quem está preso é pior que uma.
// - faction-service   Mantinha uma segunda tabela de "quem pertence a qual facção
//                     com qual patente", concorrendo com governance_memberships.
//                     Facção é um ESCOPO da governança (scope_type='faction'), não
//                     um sistema paralelo.
// - survival-service  Mexia em ActorValue (StaminaRate/CarryWeight), que é
//                     exatamente o que o death-service lê pra detectar DOWNED.
//                     Precisa nascer depois do death-service estar validado.
//
// APAGADO em 06/08/2026, na reavaliação dos três "independentes":
// - disguise-service  Segunda autoridade sobre o nome que um observador vê, e
//                     com a chave errada: o identity-service resolve por
//                     (observador, alvo) e ele resolvia só por alvo, então o
//                     disfarce nem conseguia expressar o único caso que importa
//                     — parecer outra pessoa pra quem já te conhece. O lugar
//                     certo já existe: `character_known_identities.source`
//                     aceita 'disguise' e o painel já rotula "disfarce".
//                     Ver docs/technical/PARKED_SERVICES_DECISION.md §7.
//
// Para reativar um módulo, implemente o descriptor correto acima
// com initialize(), commands[], healthCheck() e dependencies[].

// ─────────────────────────────────────────────────────────────────────────────
// Inicialização do servidor
// ─────────────────────────────────────────────────────────────────────────────

async function boot() {
  try {
    // Antes do banco: um valor de gameplay inválido aborta aqui, e é melhor
    // descobrir isso com o servidor ainda vazio.
    const options = serverOptions.load();
    console.log(`[phase0] server-options: ${options.usedFile ? options.path : 'nenhum arquivo, usando defaults'}`);
    for (const warning of options.warnings) {
      console.warn(`[phase0] server-options: ${warning}`);
    }

    db.init();
    console.log("[phase0] Database pool initialized");

    // Inicializar módulos via registry (verifica env vars, resolve deps, registra comandos)
    await moduleRegistry.bootAll();

  } catch (err) {
    console.error("[phase0] Fatal: Could not initialize database or services:", err.message);
  }
}

boot();

// ─────────────────────────────────────────────────────────────────────────────
// Runtime SkyMP
// ─────────────────────────────────────────────────────────────────────────────

if (typeof mp !== "undefined") {
  console.log("[phase0] mp API available");

  // Registra as propriedades da interface CEF/Browser para o SkyMP
  mp.makeProperty('browserVisible', {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    // Só na MUDANÇA de valor: o cliente roda updateOwner a cada frame, e
    // reaplicar todo frame atropelava o foco/visibilidade que o próprio
    // cliente controla (F2 abre e foca localmente, fechar devolve o foco).
    updateOwner: 'if (ctx.state.lastBrowserVisible !== ctx.value) { ctx.state.lastBrowserVisible = ctx.value; ctx.sp.browser.setVisible(ctx.value); }',
    updateNeighbor: ''
  });
  mp.makeProperty('browserFocused', {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    updateOwner: 'if (ctx.state.lastBrowserFocused !== ctx.value) { ctx.state.lastBrowserFocused = ctx.value; ctx.sp.browser.setFocused(ctx.value); }',
    updateNeighbor: ''
  });
  mp.makeProperty('browserModal', {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    // Fila com ids crescentes + dedupe por sentAt: ver core/browser-modal.js.
    updateOwner: browserModalQueue.UPDATE_OWNER_SNIPPET,
    updateNeighbor: ''
  });
  // Canal dedicado ao painel do jogador (não interfere no browserModal acima,
  // usado por modais pontuais como o menu de interação da governança).
  mp.makeProperty('panelData', {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    // Só repassa valores NOVOS (sentAt): reenviar o mesmo valor reabria o
    // painel logo depois de o jogador fechá-lo (handlePanelData abre a casca).
    // First run after login: the stored value is the last session's panel,
    // recorded but not opened (it opened by itself at every login).
    updateOwner: `
      ctx.state.panelDataSentAt = ctx.state.panelDataSentAt || null;
      if (!ctx.state.panelDataSeen) {
        ctx.state.panelDataSeen = true;
        if (ctx.value) { ctx.state.panelDataSentAt = ctx.value.sentAt; return; }
      }
      if (ctx.value && ctx.value.sentAt !== ctx.state.panelDataSentAt && ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
        ctx.state.panelDataSentAt = ctx.value.sentAt;
        const payload = JSON.stringify(ctx.value);
        ctx.sp.browser.executeJavaScript('window.handlePanelData && window.handlePanelData(' + payload + ')');
      }
    `,
    updateNeighbor: ''
  });
  // F8 admin panel data (staff only) — same channel-merge shape as panelData.
  mp.makeProperty(adminPanel.PROPERTY, {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    updateOwner: adminPanel.UPDATE_OWNER_SNIPPET,
    updateNeighbor: ''
  });
  // Ticket de conexão de voz (emitido pelo comando /voice) — o cliente recebe
  // {actorId, ticket, senderTicket, host, port}: `ticket` abre o WebSocket de
  // sinalização (ouvir); `senderTicket` a CEF repassa pro launcher em loopback,
  // que sobe o voice-helper.exe (falar). Ver voip-service.requestVoiceConnection.
  mp.makeProperty('voipTicket', {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    // O relay do ticket pra CEF roda toda vez que a property muda. As teclas
    // de voz (push-to-talk, ciclar modo, mutar) saíram daqui em 19/11/2026:
    // agora são keybinds por conta em core/player-shortcuts-service.js.
    // updateOwner runs on every property update, not once per /voice: relay
    // each ticket once (sentAt), or the UI opens a new WebSocket every time.
    updateOwner: `
      if (ctx.value && ctx.value.sentAt !== ctx.state.voipSentAt && ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
        ctx.state.voipSentAt = ctx.value.sentAt;
        const payload = JSON.stringify(ctx.value);
        ctx.sp.browser.executeJavaScript('window.handleVoipTicket && window.handleVoipTicket(' + payload + ')');
      }
    `,
    updateNeighbor: ''
  });

  // Prompt `[E]`: o event source compartilhado lê o FormID exato sob a mira;
  // o servidor decide tipo/rótulo e esta property apenas transporta a decisão
  // para a CEF. Proximidade valida alcance, mas nunca seleciona o alvo.
  mp.makeProperty(interactionPromptService.PROPERTY, {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    updateOwner: interactionPromptService.SNIPPET_DO_CLIENTE,
    updateNeighbor: ''
  });

  // Names of nearby players as this observer sees them (nametag-service.js).
  mp.makeProperty(nametagService.PROPERTY, {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    updateOwner: nametagService.CLIENT_SNIPPET,
    updateNeighbor: ''
  });

  // `F2` abre o painel (docs/technical/PLAYER_SHORTCUTS_AUDIT.md §1) — mesmo
  // padrão de tick+guarda do prompt `[E]` acima, ver player-shortcuts-service.js.
  mp.makeProperty(playerShortcutsService.PROPERTY, {
    isVisibleByOwner: true,
    isVisibleByNeighbors: false,
    updateOwner: playerShortcutsService.SNIPPET_DO_CLIENTE,
    updateNeighbor: ''
  });

  // O limitador é o mesmo criado lá em cima, compartilhado com o Interaction
  // Framework — ver a nota naquele bloco.
  installUiEventGateway(mp, {
    uiEventRouter,
    handleChatInput: commands.handleChatInput,
    rateLimiter: uiEventRateLimiter
  });
  installGraphicsSettings(mp);
  hostedNpcHealth.install(mp);

  // Emote menu (F4): the server plays the animation so everyone near sees it.
  const { actorRef } = require(path.join(gamemodeDir, 'core', 'papyrus'));
  uiEventRouter.register('emote', require(path.join(gamemodeDir, 'core', 'emotes')).createUiHandler({
    play: (actorId, ev) => mp.callPapyrusFunction('global', 'Debug', 'SendAnimationEvent', null, [actorRef(actorId), ev]),
    isDowned: (actorId) => {
      const c = commands.getActiveCharacterData(actorId);
      return Boolean(c && deathService.isDowned(c.characterId));
    }
  }));
} else {
  console.log("[phase0] mp API not available");
}

// Polling de conexão (a API SkyMP ainda não expõe callback de login). O monitor
// protege contra respostas de whitelist de sessões antigas e espera o ator e o
// profile aparecerem em vez de abandonar uma conexão publicada cedo pela engine.
if (typeof mp !== 'undefined') {
  // Character select after Connect (character-select-service.js): opened by
  // whitelist.js, answered here.
  const characterSelect = require(path.join(gamemodeDir, 'character-select-service'));
  uiEventRouter.register('charselect', characterSelect.handleUiEvent);
  const connectionMonitor = createConnectionMonitor({ mp, whitelist, commands, playerPanel, characterSelect });
  connectionMonitor.start();
  // Log back in where you logged out (characters.pos_*/cell_id).
  // gamemodeDir, not './': SkyMP runs this file from a temp copy, where './'
  // is not the gamemode folder ("Cannot find module './core/...'").
  require(path.join(gamemodeDir, 'core', 'position-persistence')).getInstance().start();
  createRuntimeTelemetry({
    connectionMonitor,
    uiEventRateLimiter,
    moduleRegistry
  }).start();
}
