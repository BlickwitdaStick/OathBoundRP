import { describeGamePathProblem } from '../gamePathProblem';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AuthData, LaunchGameResult, NexusAccount, ServerModsCheck } from '../types/electron';
import { Play, Settings as SettingsIcon, LogOut, FolderOpen, ShieldCheck, Download, MessageCircle } from 'lucide-react';
import heroBg from '../assets/launcher-bg.png';

interface HomeProps {
  auth: AuthData;
  setAuth: (auth: AuthData | null) => void;
}

type AppInfo = {
  launcherVersion: string;
  serverTarget?: 'live' | 'test';
  clientVersion: string | null;
  modsVersion: string | null;
  gamePath: string | null;
};

const QUEUE_POLL_INTERVAL_MS = 4000;
const SERVER_STATUS_POLL_INTERVAL_MS = 15000;

const launchFailureMessage = (result: LaunchGameResult) => {
  const detail = result.error?.trim() || result.code?.trim();
  return detail
    ? `Failed to launch Skyrim: ${detail}`
    : 'Failed to launch Skyrim. Check the installation and try again.';
};

export function Home({ auth, setAuth }: HomeProps) {
  const navigate = useNavigate();
  const [isPlaying, setIsPlaying] = useState(false);
  const [status, setStatus] = useState<string>('');
  // null = still checking. Before this the card showed a hard-coded "Online"
  // in the JSX, with no call behind it — a green dot and a label that never
  // changed even with apps/game-api down.
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [players, setPlayers] = useState<{ count: number; capacity?: number } | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  // Server-hosted mods prompt (SkyUI, RaceMenu...): shown when the server
  // requires files the player does not have; resolves true on "Download".
  // 'nexus' = Nexus mods from Nexus, the rest from the server;
  // 'server' = everything from the game server; null = not now.
  type ModChoice = 'nexus' | 'server' | null;
  const [downgrade, setDowngrade] = useState<{ gamePath: string; busy: boolean; message: string } | null>(null);
  const [modPrompt, setModPrompt] = useState<{ check: ServerModsCheck; repair?: 'verify' | 'redownload'; resolve: (choice: ModChoice) => void } | null>(null);
  const [nexusAccount, setNexusAccount] = useState<NexusAccount | null>(null);
  const [nexusKeyInput, setNexusKeyInput] = useState('');
  const [nexusBusy, setNexusBusy] = useState(false);
  // Free Nexus accounts: the launcher waits for the "Mod Manager Download" click.
  const [nexusWait, setNexusWait] = useState<{ name: string; index: number; count: number; wrongFile?: boolean } | null>(null);

  const askToInstallServerMods = (check: ServerModsCheck, repair?: 'verify' | 'redownload') =>
    new Promise<ModChoice>((resolve) => {
      setNexusAccount(check.nexusAccount || null);
      setModPrompt({
        check,
        repair,
        resolve: (choice) => {
          setModPrompt(null);
          resolve(choice);
        }
      });
    });

  const connectNexus = async () => {
    setNexusBusy(true);
    try {
      setNexusAccount(await window.electronAPI.nexusSetApiKey(nexusKeyInput));
      setNexusKeyInput('');
    } finally {
      setNexusBusy(false);
    }
  };

  const forgetNexus = async () => {
    setNexusAccount(await window.electronAPI.nexusForget());
  };

  const formatMb = (bytes: number) => bytes >= 1073741824
    ? `${(bytes / 1073741824).toFixed(1)} GB`
    : `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;

  // Texture packs bring thousands of files: show plugins/archives at the root
  // individually and everything else grouped by its top-level folder.
  const groupMissingFiles = (files: Array<{ path: string; size: number }>) => {
    const groups = new Map<string, { label: string; count: number; size: number }>();
    for (const f of files) {
      const slash = f.path.indexOf('/');
      const label = slash === -1 ? f.path : `${f.path.slice(0, slash)}/`;
      const key = label.toLowerCase();
      const g = groups.get(key) || { label, count: 0, size: 0 };
      g.count += 1;
      g.size += f.size;
      groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => b.size - a.size);
  };
  const queuePollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadAppInfo = () => {
    window.electronAPI.getAppInfo().then(setAppInfo).catch(() => {});
  };

  const stopQueuePolling = () => {
    if (queuePollRef.current !== null) {
      clearInterval(queuePollRef.current);
      queuePollRef.current = null;
    }
  };

  useEffect(() => {
    let cancelled = false;
    const checkStatus = async () => {
      try {
        const result = await window.electronAPI.checkServerStatus();
        if (cancelled) return;
        setServerOnline(result.online);
        setPlayers(result.online && typeof result.players === 'number'
          ? { count: result.players, capacity: result.capacity }
          : null);
      } catch {
        if (!cancelled) {
          setServerOnline(false);
          setPlayers(null);
        }
      }
    };
    checkStatus();
    const interval = setInterval(checkStatus, SERVER_STATUS_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    return () => stopQueuePolling();
  }, []);

  useEffect(() => {
    loadAppInfo();
  }, []);

  // `invalid_ticket`/`not_authenticated` from apps/game-api mean that not even
  // the launcher session (30 days, see migration-v25) could issue a valid
  // ticket — the only real way out is logging in again. Before this the
  // player only saw a raw "Error: invalid_ticket" on screen, with no hint
  // that they needed to log in again.
  const isSessionExpiredMessage = (message: unknown) =>
    message === 'invalid_ticket' || message === 'not_authenticated';

  const handleSessionExpired = async () => {
    stopQueuePolling();
    setIsPlaying(false);
    setStatus('Session expired. Please sign in again...');
    await window.electronAPI.discordLogout();
    setTimeout(() => setAuth(null), 1500);
  };

  const startQueuePolling = (gamePath: string) => {
    stopQueuePolling();
    let polling = false;
    queuePollRef.current = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const pollRes = await window.electronAPI.pollQueue();
        if (pollRes.status === 'queued') {
          setStatus(`In queue (position: ${pollRes.position})`);
          return;
        }
        stopQueuePolling();
        if (pollRes.status === 'success') {
          setStatus('Launching Skyrim...');
          setIsPlaying(true);
          try {
            const launchResult = await window.electronAPI.launchGame(gamePath, pollRes.ticket);
            setStatus(launchResult.ok ? 'Skyrim launched.' : launchFailureMessage(launchResult));
          } finally {
            setIsPlaying(false);
          }
          return;
        }
        if (isSessionExpiredMessage(pollRes.message)) {
          await handleSessionExpired();
          return;
        }
        setStatus(`Error: ${pollRes.message || 'queue unavailable'}`);
      } catch (e: any) {
        stopQueuePolling();
        setStatus(`Error: ${e.message}`);
      } finally {
        polling = false;
      }
    }, QUEUE_POLL_INTERVAL_MS);
  };

  const handleLogout = async () => {
    stopQueuePolling();
    await window.electronAPI.discordLogout();
    setAuth(null);
  };

  const handleChangePath = async () => {
    const selected = await window.electronAPI.selectGamePath();
    if (!selected) return;
    const valid = await window.electronAPI.saveGamePath(selected);
    if (valid.ok) loadAppInfo();
    else setStatus(describeGamePathProblem(valid.reason));
  };

  const runDowngrade = async () => {
    if (!downgrade) return;
    const d = downgrade;
    setDowngrade({ ...d, busy: true, message: 'Starting...' });
    const off = window.electronAPI.onDowngradeProgress((p) => {
      let message = '';
      if (p.phase === 'steam-exit') message = 'Closing Steam...';
      else if (p.phase === 'download') {
        const pct = p.total ? Math.floor((100 * (p.done || 0)) / p.total) : 0;
        message = `Steam is downloading Skyrim 1.6.1170 (part ${(p.index || 0) + 1} of ${p.count || 3}): ${pct}%. Keep Steam open.`;
      } else if (p.phase === 'verify') message = 'Checking the download...';
      else if (p.phase === 'copy') message = 'Copying 1.6.1170 into your Skyrim folder. If Windows asks for administrator rights, accept.';
      else if (p.phase === 'done') message = 'Done.';
      if (message) setDowngrade((cur) => cur && ({ ...cur, message }));
    });
    const r = await window.electronAPI.downgradeSkyrim(d.gamePath);
    off();
    if (r.ok) {
      setDowngrade(null);
      setStatus(r.warnings && r.warnings.length > 0
        ? `Skyrim is now 1.6.1170. ${r.warnings.join(' ')} Then press Play.`
        : 'Skyrim is now 1.6.1170 and Steam will not update it. Press Play.');
    } else {
      setDowngrade({ ...d, busy: false, message: r.error || 'The downgrade failed.' });
    }
  };

  // The server sends progress for every chunk of every file. The text changes
  // at most twice a second and names no file, so it no longer flickers.
  const lastProgressAt = useRef(0);
  const progressListening = useRef(false);
  const followServerModsProgress = () => {
    lastProgressAt.current = 0;
    if (progressListening.current) return;
    progressListening.current = true;
    window.electronAPI.onServerModsProgress((p) => {
      const pct = p.bytesTotal ? Math.floor(((p.bytesDone || 0) / p.bytesTotal) * 100) : null;
      const step = p.count ? ` (${(p.index || 0) + 1}/${p.count})` : '';
      if (p.phase === 'server' || p.phase === 'nexus-download') {
        const t = Date.now();
        const finished = !!p.bytesTotal && (p.bytesDone || 0) >= p.bytesTotal;
        if (!finished && t - lastProgressAt.current < 500) return;
        lastProgressAt.current = t;
      }
      if (p.phase === 'nexus-wait') {
        setNexusWait({ name: p.name || '', index: p.index || 0, count: p.count || 0 });
        setStatus(`Waiting for you on Nexus Mods${step}: ${p.name}`);
        return;
      }
      if (p.phase === 'nexus-wrong-file') {
        setNexusWait((w) => (w ? { ...w, wrongFile: true } : w));
        return;
      }
      setNexusWait(null);
      if (p.phase === 'nexus-download') {
        setStatus(`Downloading from Nexus Mods${step}: ${p.name}${pct === null ? '' : ` — ${pct}%`}`);
      } else if (p.phase === 'nexus-extract') {
        setStatus(`Unpacking${step}: ${p.name}`);
      } else {
        const files = p.count ? `, file ${((p.index || 0) + 1).toLocaleString()} of ${p.count.toLocaleString()}` : '';
        const size = p.bytesTotal ? ` (${formatMb(p.bytesDone || 0)} of ${formatMb(p.bytesTotal)}${files})` : '';
        setStatus(`Downloading the server's mods: ${pct === null ? '' : `${pct}%`}${size}`);
      }
    });
  };

  // Maintenance: re-check SKSE, the game interface and the voice helper, then
  // re-hash every server mod file (verify) or fetch them all again
  // (redownload), and fix what is wrong. Skyrim must be closed.
  const handleRepairMods = async (mode: 'verify' | 'redownload') => {
    setIsPlaying(true);
    try {
      const config = await window.electronAPI.getLauncherConfig();
      const gamePath = config.gamePath;
      if (!gamePath) {
        setStatus('Choose your Skyrim folder first.');
        return;
      }
      if (await window.electronAPI.isGameRunning()) {
        setStatus('Close Skyrim before verifying files.');
        return;
      }
      setStatus('Checking SKSE...');
      const offSkse = window.electronAPI.onSkseProgress((p) => {
        setStatus(`Reinstalling SKSE: ${p.total ? Math.floor((100 * p.done) / p.total) : 0}%`);
      });
      const skse = await window.electronAPI.ensureSkse(gamePath);
      offSkse();
      if (!skse.ok) {
        setStatus(skse.error || 'Could not set up SKSE.');
        return;
      }
      setStatus('Checking the game interface...');
      const ui = await window.electronAPI.ensureSkympUi(gamePath);
      if (!ui.ok) {
        setStatus(`Could not repair the game interface: ${ui.error || 'bundle unavailable'}`);
        return;
      }
      await window.electronAPI.ensureVoiceHelper(gamePath);
      setStatus(mode === 'verify' ? 'Verifying server mods (every file is checked, this can take a few minutes)...' : 'Getting the server mods list...');
      let lastVerifyAt = 0;
      const offVerify = mode === 'verify' ? window.electronAPI.onServerModsCheckProgress((p) => {
        if (p.done < p.total && Date.now() - lastVerifyAt >= 500 && (lastVerifyAt = Date.now())) setStatus(`Verifying server mods... ${p.done.toLocaleString()} / ${p.total.toLocaleString()} files.`);
      }) : () => {};
      const check = await window.electronAPI.checkServerMods(gamePath, mode === 'verify' ? { verify: true } : { redownload: true }).finally(offVerify);
      if (!check.ok) {
        setStatus(`Could not check the server's mods: ${check.error || 'server unavailable'}`);
        return;
      }
      if (!check.missing || check.missing.length === 0) {
        setStatus(`All ${check.totalFiles ?? 0} server mod files are installed and intact.`);
        return;
      }
      const choice = await askToInstallServerMods(check, mode);
      if (!choice) {
        setStatus(mode === 'verify' ? `${check.missing.length} server mod file(s) are missing or damaged. Click Verify Mods again to fix them.` : 'Redownload cancelled.');
        return;
      }
      followServerModsProgress();
      setStatus('Downloading server mods...');
      const installed = await window.electronAPI.installServerMods(gamePath, { useNexus: choice === 'nexus', redownload: mode === 'redownload' });
      setNexusWait(null);
      if (!installed.ok) {
        setStatus(`Server mods download failed: ${installed.error || 'unknown error'}`);
        return;
      }
      if (installed.warnings && installed.warnings.length > 0) console.warn('[mods]', installed.warnings.join('\n'));
      const count = (installed.installed?.length || 0) + (installed.nexusInstalled || 0);
      setStatus(mode === 'verify' ? `Fixed ${count} server mod file(s).` : `Downloaded ${count} server mod file(s) again.`);
    } catch (e: any) {
      setStatus(`Error: ${e.message}`);
    } finally {
      setNexusWait(null);
      setIsPlaying(false);
    }
  };

  // Settings → Verify & Repair / Reinstall All Mods run the flow above here,
  // where the Nexus prompt and the progress live.
  const location = useLocation();
  const repairStarted = useRef(false);
  useEffect(() => {
    const repair = (location.state as { repair?: 'verify' | 'redownload' } | null)?.repair;
    if (!repair || repairStarted.current) return;
    repairStarted.current = true;
    navigate('/home', { replace: true, state: null });
    handleRepairMods(repair);
  }, []);

  const handlePlay = async () => {
    setIsPlaying(true);
    setStatus('Checking launcher version...');
    try {
      // 1. Launcher: a newer one is installed first and the launcher restarts.
      const offLauncher = window.electronAPI.onLauncherUpdateProgress((p) => {
        setStatus(p.total ? `Updating the launcher: ${Math.floor((100 * p.done) / p.total)}%` : 'Updating the launcher...');
      });
      const current = await window.electronAPI.ensureLauncherCurrent();
      offLauncher();
      if (!current.ok) {
        setStatus(current.error || 'Could not update the launcher.');
        return;
      }
      if (current.updating) {
        setStatus(`Installing launcher ${current.version}. It opens again when done; press Play there.`);
        return;
      }
      if (current.skipped) console.warn('[launcher] update check skipped:', current.skipped);

      setStatus('Checking game folder...');
      const config = await window.electronAPI.getLauncherConfig();
      const gamePath = config.gamePath;
      if (!gamePath) {
        setStatus('Configure the Skyrim directory before playing.');
        navigate('/settings', { state: { notice: describeGamePathProblem('empty') } });
        return;
      }

      const pathOk = await window.electronAPI.checkGamePath(gamePath);
      if (!pathOk.ok) {
        setStatus(`Invalid game directory: ${pathOk.reason}`);
        navigate('/settings', { state: { notice: describeGamePathProblem(pathOk.reason) } });
        return;
      }

      // Our files are swapped into the Skyrim folder only for our session; a
      // Skyrim already open (ours or another server's) has to close first.
      if (await window.electronAPI.isGameRunning()) {
        setStatus('Skyrim is already running. Close it before starting OATHBOUND.');
        return;
      }

      setStatus('Checking SKSE...');
      const offSkse = window.electronAPI.onSkseProgress((p) => {
        setStatus(`Installing SKSE from skse.silverlock.org: ${p.total ? Math.floor((100 * p.done) / p.total) : 0}%`);
      });
      const skse = await window.electronAPI.ensureSkse(gamePath);
      offSkse();
      if (!skse.ok) {
        setStatus(skse.error || 'Could not set up SKSE.');
        if (skse.code === 'wrong-skyrim-version') setDowngrade({ gamePath, busy: false, message: '' });
        return;
      }

      setStatus('Checking the game interface...');
      const ui = await window.electronAPI.ensureSkympUi(gamePath);
      if (!ui.ok) {
        setStatus(`Failed to install the interface: ${ui.error || 'bundle unavailable'}`);
        return;
      }

      // Proximity voice: optional, never blocks PLAY. If the helper didn't come
      // in the package (skipped) or the copy failed, carry on — voice just won't work.
      const voice = await window.electronAPI.ensureVoiceHelper(gamePath);
      if (!voice.ok) {
        console.warn('[launcher] voice-helper not installed:', voice.error);
      }

      setStatus('Validating client version...');
      const clientUpdate = await window.electronAPI.checkClientUpdate(gamePath);
      if (clientUpdate.error) {
        setStatus(`Could not validate the client version: ${clientUpdate.error}`);
        return;
      }
      if (clientUpdate.updateAvailable) {
        setStatus(`Required client update: ${clientUpdate.version}. Install it from Settings.`);
        navigate('/settings', { state: { notice: `A client update (${clientUpdate.version}) is required: click Update Client below.` } });
        return;
      }

      await window.electronAPI.ensureSkyrimIni({ repairOnly: true });

      // Mods the server hosts (skymp/client-mods). Must run before verifyMods:
      // the parity gate expects these plugins to be installed and enabled.
      // 2. Patch: the server's mod set, by its manifest version.
      setStatus('Checking patch version...');
      // Only worth showing when files are being read in full (first check in a
      // game folder, after a Verify): otherwise the check is over in seconds.
      let lastCheckAt = 0;
      const offCheck = window.electronAPI.onServerModsCheckProgress((p) => {
        if (p.read > 0 && p.done < p.total && Date.now() - lastCheckAt >= 500) {
          lastCheckAt = Date.now();
          setStatus(`Checking patch version... ${p.done.toLocaleString()} / ${p.total.toLocaleString()} files. The first check in a game folder reads every file once.`);
        }
      });
      const serverMods = await window.electronAPI.checkServerMods(gamePath).finally(offCheck);
      if (!serverMods.ok) {
        setStatus(`Could not check the server's mods: ${serverMods.error || 'server unavailable'}`);
        return;
      }
      if (serverMods.missingBase && serverMods.missingBase.length > 0) {
        // Not downloadable: these come with Skyrim Anniversary Edition.
        setStatus(`This server needs base-game files you don't have: ${serverMods.missingBase.join(', ')}. ` +
          'They come with Skyrim Anniversary Edition (free Creation Club content) - verify your game files in Steam.');
        return;
      }
      if (serverMods.missing && serverMods.missing.length > 0) {
        // A patch on top of an install is applied straight away; only a big
        // first install (Nexus archives on offer) asks where to download from.
        const firstInstall = (serverMods.nexus?.archives?.length || 0) > 0;
        const choice = firstInstall ? await askToInstallServerMods(serverMods) : 'server';
        if (!choice) {
          setStatus('This server requires its mods to play. Click PLAY again when you want to install them.');
          return;
        }
        followServerModsProgress();
        setStatus(`Updating to patch ${serverMods.version}...`);
        const installed = await window.electronAPI.installServerMods(gamePath, { useNexus: choice === 'nexus' });
        setNexusWait(null);
        if (!installed.ok) {
          setStatus(`Server mods download failed: ${installed.error || 'unknown error'}`);
          return;
        }
        if (installed.warnings && installed.warnings.length > 0) {
          console.warn('[mods]', installed.warnings.join('\n'));
        }
      } else {
        // Files already present: still make sure the plugins are enabled.
        const enabled = await window.electronAPI.enableServerPlugins(gamePath);
        if (!enabled.ok) {
          setStatus(`Could not enable the server's plugins: ${enabled.error || 'unknown error'}`);
          return;
        }
      }

      setStatus('Validating mods with the server...');
      const verify = await window.electronAPI.verifyMods(gamePath);
      if (!verify.success) {
        setStatus(`Invalid mods: ${verify.error || 'validation failed'}`);
        return;
      }

      if (verify.loadOrder) {
        await window.electronAPI.syncLoadorder(gamePath, verify.loadOrder);
        const analysis = await window.electronAPI.analyzePlugins(gamePath, verify.loadOrder);
        if (!analysis.ok) {
          setStatus(`Load-order problem: ${analysis.problems[0]}`);
          return;
        }
      }

      // 3. Launch.
      setStatus('Joining queue...');
      const queueRes = await window.electronAPI.joinQueue(serverMods.version);
      if (queueRes.code === 'launcher_outdated' || queueRes.code === 'patch_outdated') {
        setStatus(queueRes.message);
        return;
      }
      if (queueRes.status === 'queued') {
        setStatus(`In queue (position: ${queueRes.position})`);
        startQueuePolling(gamePath);
        return;
      }
      if (queueRes.status === 'success') {
        setStatus('Launching Skyrim...');
        const launchResult = await window.electronAPI.launchGame(gamePath, queueRes.ticket);
        setStatus(launchResult.ok ? 'Skyrim launched.' : launchFailureMessage(launchResult));
        return;
      }
      if (isSessionExpiredMessage(queueRes.message)) {
        await handleSessionExpired();
        return;
      }
      setStatus(`Error: ${queueRes.message || 'queue unavailable'}`);
    } catch (e: any) {
      setStatus(`Error: ${e.message}`);
    } finally {
      setIsPlaying(false);
    }
  };

  const statusDotClass = serverOnline === null ? 'checking' : serverOnline ? 'online' : 'offline';
  const statusLabel = serverOnline === null ? 'Checking' : serverOnline ? 'Online' : 'Offline';

  return (
    <div className="hero-shell has-image" style={{ ['--hero-image' as any]: `url(${heroBg})` }}>
      <nav className="dashboard-nav">
        <div className="nav-brand">
          <img src="/logo.png" alt="" />
          <span>OATHBOUND RP</span>
        </div>

        <div className="nav-tabs">
          <button className="nav-tab active">Home</button>
          <button className="nav-tab" onClick={() => navigate('/settings')}>
            <SettingsIcon size={14} /> Settings
          </button>
        </div>

        <div className="nav-right">
          <div className="status-pill">
            <span className={`status-dot ${statusDotClass}`} />
            {appInfo?.serverTarget === 'test' ? `Test Server · ${statusLabel}` : statusLabel}
          </div>
          <div className="identity-chip">
            {auth.avatar ? (
              <img src={auth.avatar} alt="Avatar" />
            ) : (
              <div className="identity-fallback" />
            )}
            <span>{auth.globalName}</span>
          </div>
          <button className="icon-btn" onClick={handleLogout} title="Sign Out">
            <LogOut size={16} />
          </button>
        </div>
      </nav>

      <div className="dashboard-body">
        <aside className="info-sidebar hud-panel">
          <div>
            <div className="info-section-title">Information</div>
            <div className="info-row">
              <span className="info-row-label">Launcher</span>
              <span className="info-row-value">v{appInfo?.launcherVersion ?? '—'}</span>
            </div>
          </div>

          <div>
            <div className="info-section-title">Game Directory</div>
            <div className="info-path" title={appInfo?.gamePath || ''}>{appInfo?.gamePath || 'Not configured'}</div>
            <div className="maintenance-list">
              <button className="maintenance-btn" onClick={handleChangePath}>
                <FolderOpen size={14} /> Change Folder
              </button>
            </div>
          </div>

          <div>
            <div className="info-section-title">Maintenance</div>
            <div className="maintenance-list">
              <button className="maintenance-btn" onClick={() => handleRepairMods('verify')} disabled={isPlaying}>
                <ShieldCheck size={14} /> Verify Mods
              </button>
              <button className="maintenance-btn" onClick={() => handleRepairMods('redownload')} disabled={isPlaying}>
                <Download size={14} /> Redownload Mods
              </button>
              <button className="maintenance-btn" onClick={() => navigate('/settings')}>
                <SettingsIcon size={14} /> Advanced Settings
              </button>
            </div>
          </div>

          <div>
            <div className="info-section-title">Community</div>
            <div className="maintenance-list">
              <button className="maintenance-btn" onClick={() => window.electronAPI.openDiscord()}>
                <MessageCircle size={14} /> Join our Discord
              </button>
            </div>
          </div>
        </aside>

        <div className="dashboard-main">
          <h1 className="brand-title" style={{ fontSize: '36px' }}>OATHBOUND RP</h1>

          <div className="brand-flourish">
            <span className="brand-flourish-mark" />
          </div>

          <div className="status-card hud-panel">
            <div className="status-card-label">Server Status</div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', marginBottom: '8px' }}>
              <span className={`status-dot ${statusDotClass}`} style={{ width: '10px', height: '10px' }} />
              <span style={{ fontSize: '20px', fontWeight: 600 }}>{statusLabel}</span>
            </div>
            {players && (
              <div className="player-count">
                {players.count} {players.count === 1 ? 'player' : 'players'} online
                {players.capacity ? ` (${players.capacity} max)` : ''}
              </div>
            )}
            <p style={{ color: 'var(--text-muted)', fontSize: '14px' }}>Mods validated automatically</p>
          </div>

          <button
            className="btn-primary"
            style={{ width: '100%', maxWidth: '400px', padding: '18px', fontSize: '20px' }}
            onClick={handlePlay}
            disabled={isPlaying || serverOnline === false}
          >
            <Play size={24} />
            {isPlaying ? 'PLEASE WAIT' : 'PLAY'}
          </button>

          <p className="launch-status">{status}</p>
        </div>
      </div>

      {downgrade && (
        <div className="mods-prompt-overlay" role="dialog" aria-modal="true" aria-labelledby="downgrade-title">
          <div className="mods-prompt hud-panel">
            <h2 id="downgrade-title" className="mods-prompt-title">Downgrade Skyrim to 1.6.1170</h2>
            <p className="mods-prompt-text">
              The server runs Skyrim 1.6.1170. Your own Steam downloads that version: Steam restarts, downloads about
              16 GB, and the launcher copies it into your Skyrim folder. Stay logged in to Steam with the account that
              owns Skyrim. No password is needed. Your current SkyrimSE.exe and master files are backed up first.
            </p>
            {downgrade.message && <p className="mods-prompt-text">{downgrade.message}</p>}
            <div className="mods-prompt-actions">
              <button className="maintenance-btn" disabled={downgrade.busy} onClick={() => setDowngrade(null)}>Not now</button>
              <button
                className="btn-primary"
                disabled={downgrade.busy}
                onClick={runDowngrade}
              >
                Downgrade with Steam
              </button>
            </div>
          </div>
        </div>
      )}

      {modPrompt && (
        <div className="mods-prompt-overlay" role="dialog" aria-modal="true" aria-labelledby="mods-prompt-title">
          <div className="mods-prompt hud-panel">
            <h2 id="mods-prompt-title" className="mods-prompt-title">
              {modPrompt.repair === 'redownload' ? 'Redownload server mods' : modPrompt.repair === 'verify' ? 'Some server mods need fixing' : 'This server requires mods'}
            </h2>
            <p className="mods-prompt-text">
              {modPrompt.check.missing?.length} file{modPrompt.check.missing?.length === 1 ? '' : 's'} to download
              ({formatMb(modPrompt.check.bytesNeeded || 0)}) into your Skyrim Data folder.
              {modPrompt.check.plugins && modPrompt.check.plugins.length > 0 && (
                <> {modPrompt.check.plugins.length} plugins will be enabled.</>
              )}
            </p>
            {modPrompt.check.plugins && modPrompt.check.plugins.length > 0 && (
              <details className="mods-prompt-plugins">
                <summary>Show plugins</summary>
                <div>{modPrompt.check.plugins.join(', ')}</div>
              </details>
            )}
            <ul className="mods-prompt-list">
              {groupMissingFiles(modPrompt.check.missing || []).map((g) => (
                <li key={g.label}>
                  <span>{g.label}{g.count > 1 ? ` (${g.count} files)` : ''}</span>
                  <span>{formatMb(g.size)}</span>
                </li>
              ))}
            </ul>
            {(() => {
              const nexus = modPrompt.check.nexus;
              if (!nexus || nexus.archives.length === 0) {
                return (
                  <div className="mods-prompt-actions">
                    <button className="maintenance-btn" onClick={() => modPrompt.resolve(null)}>Not now</button>
                    <button className="btn-primary" onClick={() => modPrompt.resolve('server')}>{modPrompt.repair ? 'Download' : 'Download and play'}</button>
                  </div>
                );
              }
              const connected = !!nexusAccount?.connected;
              return (
                <>
                  <div className="nexus-box">
                    <div className="nexus-split">
                      <span>From Nexus Mods: <strong>{nexus.archives.length} mod{nexus.archives.length === 1 ? '' : 's'}</strong></span>
                      <span>{formatMb(nexus.nexusBytes)}</span>
                    </div>
                    <div className="nexus-split">
                      <span>From the OATHBOUND server: <strong>{nexus.serverFiles} file{nexus.serverFiles === 1 ? '' : 's'}</strong></span>
                      <span>{formatMb(nexus.serverBytes)}</span>
                    </div>
                    {connected ? (
                      <p className="nexus-note">
                        Nexus account: <strong>{nexusAccount?.name}</strong> ({nexusAccount?.isPremium ? 'Premium: downloads start on their own' : 'free'}).{' '}
                        <button className="link-btn" onClick={forgetNexus}>Use another key</button>
                        {!nexusAccount?.isPremium && (
                          <><br />For each mod, its Nexus page opens in your browser. Click <strong>Mod Manager Download</strong> (then <strong>Slow download</strong>), and the launcher takes it from there.</>
                        )}
                      </p>
                    ) : (
                      <>
                        <p className="nexus-note">
                          Most of these mods come from Nexus Mods, so they download fast and the authors get the credit.
                          Paste your personal Nexus API key (free account is fine).{' '}
                          <button className="link-btn" onClick={() => window.electronAPI.nexusOpenKeyPage()}>Get my API key</button>
                        </p>
                        <div className="nexus-key-row">
                          <input
                            type="password"
                            className="nexus-key-input"
                            placeholder="Nexus Mods API key"
                            value={nexusKeyInput}
                            onChange={(e) => setNexusKeyInput(e.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <button className="maintenance-btn" onClick={connectNexus} disabled={nexusBusy || nexusKeyInput.trim() === ''}>
                            {nexusBusy ? 'Checking...' : 'Connect'}
                          </button>
                        </div>
                        {nexusAccount?.error && <p className="nexus-error">{nexusAccount.error}</p>}
                      </>
                    )}
                  </div>
                  <div className="mods-prompt-actions">
                    <button className="link-btn" onClick={() => modPrompt.resolve('server')}>Everything from the server instead (slower)</button>
                    <button className="maintenance-btn" onClick={() => modPrompt.resolve(null)}>Not now</button>
                    <button className="btn-primary" onClick={() => modPrompt.resolve('nexus')} disabled={!connected}>{modPrompt.repair ? 'Download' : 'Download and play'}</button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {nexusWait && (
        <div className="mods-prompt-overlay" role="dialog" aria-modal="true" aria-labelledby="nexus-wait-title">
          <div className="mods-prompt hud-panel">
            <h2 id="nexus-wait-title" className="mods-prompt-title">Download on Nexus Mods</h2>
            <p className="mods-prompt-text">
              Mod {nexusWait.index + 1} of {nexusWait.count}: <strong>{nexusWait.name}</strong>.
              Its page is open in your browser. Click <strong>Mod Manager Download</strong>, then <strong>Slow download</strong>.
              If the browser asks to open the OATHBOUND launcher, allow it.
            </p>
            {nexusWait.wrongFile && (
              <p className="nexus-error">That link was for a different file. Use the button on the page that just opened.</p>
            )}
            <div className="mods-prompt-actions">
              <button className="link-btn" onClick={() => window.electronAPI.nexusSkipCurrent()}>Skip: get it from the server</button>
              <button className="maintenance-btn" onClick={() => window.electronAPI.nexusReopenPage()}>Open the page again</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


