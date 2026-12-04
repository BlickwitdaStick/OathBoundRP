import { useEffect, useState } from 'react';
import { Server } from 'lucide-react';

type Target = 'live' | 'test';

const LABELS: Record<Target, string> = { live: 'Live Server', test: 'Test Server' };

/**
 * Live (the VPS) or Test (a server running on this PC). Each keeps its own
 * login, so the window reloads after a switch and asks to sign in if needed.
 */
export function ServerSwitch({ compact = false }: { compact?: boolean }) {
  const [info, setInfo] = useState<{ target: Target; live: string; test: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    window.electronAPI.getServerTarget().then(setInfo).catch(() => {});
  }, []);

  const pick = async (target: Target) => {
    if (!info || target === info.target || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await window.electronAPI.setServerTarget(target);
      if (!r.ok) { setError(r.error || 'Could not switch servers.'); return; }
      window.location.reload();
    } finally {
      setBusy(false);
    }
  };

  if (!info) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: compact ? 'center' : 'stretch' }}>
      <div style={{ display: 'flex', gap: '8px' }}>
        {(['live', 'test'] as Target[]).map(t => (
          <button
            key={t}
            className={info.target === t ? 'btn-primary' : 'btn-secondary'}
            onClick={() => pick(t)}
            disabled={busy}
            title={info[t]}
            style={{ padding: compact ? '8px 14px' : '12px 16px', fontSize: compact ? '13px' : undefined }}
          >
            <Server size={compact ? 14 : 18} /> {LABELS[t]}
          </button>
        ))}
      </div>
      <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
        Connecting to {LABELS[info.target]} ({info[info.target]})
      </span>
      {error && <span style={{ color: 'var(--error)', fontSize: '13px' }}>{error}</span>}
    </div>
  );
}
