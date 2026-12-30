import { useEffect, useState } from 'react';
import type { NexusAccount } from '../types/electron';

type TestMod = { name: string; size: number; page: string };

/** The only screen of the build for Nexus Mods staff: account, downloads, result. */
export function NexusTest() {
  const [account, setAccount] = useState<NexusAccount | null>(null);
  const [mods, setMods] = useState<TestMod[]>([]);
  const [keyInput, setKeyInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [status, setStatus] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);

  useEffect(() => {
    window.electronAPI.nexusGetAccount().then(setAccount);
    window.electronAPI.nexusTestMods().then(setMods);
    window.electronAPI.onServerModsProgress((p) => {
      if (p.phase === 'nexus-wrong-file') {
        setStatus('That was a different file. Use the button on the page the launcher opened.');
        return;
      }
      setWaiting(p.phase === 'nexus-wait');
      const step = `(${(p.index || 0) + 1}/${p.count || 0}) ${p.name || ''}`;
      if (p.phase === 'nexus-wait') setStatus(`${step}: click Mod Manager Download, then Slow download, on the page in your browser.`);
      else if (p.phase === 'nexus-download') setStatus(`${step}: downloading ${p.bytesTotal ? Math.floor((100 * (p.bytesDone || 0)) / p.bytesTotal) : 0}%`);
      else setStatus(`${step}: unpacking`);
    });
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      setAccount(await window.electronAPI.nexusSetApiKey(keyInput));
      setKeyInput('');
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    setBusy(true);
    setWarnings([]);
    setStatus('Checking the account...');
    try {
      const r = await window.electronAPI.nexusTestInstall();
      setWarnings(r.warnings);
      setStatus(`Done: ${r.installed} file(s) installed.`);
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    } finally {
      setWaiting(false);
      setBusy(false);
    }
  };

  return (
    <div className="mods-prompt-overlay" style={{ top: '40px' }}>
      <div className="mods-prompt hud-panel">
        <h2 className="mods-prompt-title">Nexus Mods test build</h2>
        <p className="mods-prompt-text">
          OATHBOUND RP is a free Skyrim roleplay server. Its launcher installs the mods the server needs from Nexus Mods.
          This build does the same with {mods.length} small mods, into its own folder. Skyrim is not needed.
        </p>
        <div className="nexus-box">
          {mods.map((m) => (
            <div className="nexus-split" key={m.page}>
              <span>{m.name}</span>
              <span>{(m.size / 1024 / 1024).toFixed(2)} MB</span>
            </div>
          ))}
          {account?.connected ? (
            <p className="nexus-note">
              Nexus account: <strong>{account.name}</strong> ({account.isPremium ? 'Premium: downloads start on their own' : 'free: each mod page opens in the browser'}).{' '}
              <button className="link-btn" disabled={busy} onClick={async () => setAccount(await window.electronAPI.nexusForget())}>Use another key</button>
            </p>
          ) : (
            <>
              <p className="nexus-note">
                Paste a personal Nexus API key.{' '}
                <button className="link-btn" onClick={() => window.electronAPI.nexusOpenKeyPage()}>Get my API key</button>
              </p>
              <div className="nexus-key-row">
                <input
                  type="password"
                  className="nexus-key-input"
                  placeholder="Nexus Mods API key"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button className="maintenance-btn" onClick={connect} disabled={busy || keyInput.trim() === ''}>Connect</button>
              </div>
              {account?.error && <p className="nexus-error">{account.error}</p>}
            </>
          )}
        </div>
        {status && <p className="mods-prompt-text">{status}</p>}
        {warnings.map((w) => <p className="nexus-error" key={w}>{w}</p>)}
        <div className="mods-prompt-actions">
          {waiting && (
            <>
              <button className="link-btn" onClick={() => window.electronAPI.nexusReopenPage()}>Open the page again</button>
              <button className="maintenance-btn" onClick={() => window.electronAPI.nexusSkipCurrent()}>Skip</button>
            </>
          )}
          <button className="maintenance-btn" onClick={() => window.electronAPI.nexusTestOpenFolder()}>Open folder</button>
          <button className="btn-primary" onClick={download} disabled={busy || !account?.connected}>Download</button>
        </div>
      </div>
    </div>
  );
}
