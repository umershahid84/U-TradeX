import React, { useCallback, useEffect, useState } from 'react';
import './SchwabDialog.css';

interface Status {
  configured: boolean;
  connected: boolean;
  appKeyHint: string | null;
  callback: string;
  loginExpiresAt: number | null;
  daysLeft: number | null;
  expired: boolean;
  lastError: string | null;
  authUrl?: string;
  autoCallback: boolean;
  autoCallbackUrl: string;
}

const call = async (sub: string, body?: object): Promise<any> => {
  const r = await fetch(`/api/schwab/${sub}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
};

/** Top-bar chip: Schwab link status; opens the setup / reconnect dialog */
export const SchwabButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<Status | null>(null);
  const refresh = useCallback(() => call('status').then(setSt).catch(() => setSt(null)), []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5 * 60_000);
    return () => clearInterval(t);
  }, [refresh]);
  // not available (hosted copy, or another computer): show nothing
  if (!st) return null;
  const warn = st.configured && (st.expired || (st.daysLeft !== null && st.daysLeft < 2));
  const label = st.connected ? `Schwab ${st.daysLeft !== null ? `· ${st.daysLeft < 1 ? '<1' : Math.floor(st.daysLeft)}d` : ''}` : st.expired ? 'Schwab · reconnect' : 'Schwab';
  return (
    <>
      <button type="button" className={`ws-menu-btn sch-btn ${st.connected && !warn ? 'ok' : warn ? 'warn' : ''}`} onClick={() => setOpen(true)} title="Schwab index data: connect or renew the login">
        <span className="sch-dot" /> {label}
      </button>
      {open && <SchwabDialog st={st} onClose={() => { setOpen(false); refresh(); }} onChange={setSt} />}
    </>
  );
};

const SchwabDialog: React.FC<{ st: Status; onClose: () => void; onChange: (s: Status) => void }> = ({ st, onClose, onChange }) => {
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [callback, setCallback] = useState(st.callback || st.autoCallbackUrl);
  const [pasted, setPasted] = useState('');
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setMsg('');
    try { await f(); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (st.configured) call('authurl').then((j) => setAuthUrl(j.authUrl)).catch(() => undefined);
  }, [st.configured]);
  // the login finishes in the other tab: watch for it
  useEffect(() => {
    const t = setInterval(() => call('status').then((j) => { if (j.connected && !st.connected) { onChange(j); setMsg('Connected.'); } else onChange(j); }).catch(() => undefined), 2000);
    return () => clearInterval(t);
  }, [onChange, st.connected]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);

  const saveKeys = () => run(async () => {
    const j = await call('config', { appKey: key, appSecret: secret, callback });
    setAuthUrl(j.authUrl);
    onChange(j);
    setSecret('');
    setMsg('Saved on this computer. Now step 2.');
  });
  const connect = () => run(async () => {
    const j = await call('connect', { pasted });
    onChange(j);
    setPasted('');
    setMsg('Connected.');
  });
  const disconnect = () => run(async () => onChange(await call('disconnect', {})));

  return (
    <div className="sch-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sch-dialog" role="dialog" aria-label="Schwab connection">
        <div className="sch-head">
          <h3>Schwab: index prices &amp; candles</h3>
          <button type="button" className="sch-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <p className="sch-lead">Moomoo's API does not price US indices, so SPX, NDX, DJI, Nasdaq Composite, Russell 2000 and VIX come from Schwab (read-only market data) while it is connected. Everything else stays on Moomoo.</p>

        <div className={`sch-status ${st.connected ? 'ok' : st.expired ? 'warn' : ''}`}>
          {st.connected
            ? `Connected. Login lapses in about ${st.daysLeft} day${st.daysLeft === 1 ? '' : 's'}${st.loginExpiresAt ? ` (${new Date(st.loginExpiresAt).toLocaleString()})` : ''}, then redo step 2 below.`
            : st.expired
              ? 'Your Schwab login has lapsed. Do step 2 again (about a minute).'
              : st.configured ? 'Keys saved. Do step 2 to log in.' : 'Not set up.'}
          {st.lastError && !st.connected && <div className="sch-err">{st.lastError}</div>}
        </div>

        <h4>1. App key and secret {st.configured && <small>(saved: {st.appKeyHint})</small>}</h4>
        <p className="sch-help">From your app at developer.schwab.com (status "Ready For Use"). Type them here: they are stored in <code>data/schwab.json</code> on this computer only. Its callback URL must match the one below exactly.</p>
        <div className="sch-grid">
          <label>App key<input value={key} onChange={(e) => setKey(e.target.value)} placeholder={st.configured ? 'leave empty to keep the saved key' : ''} autoComplete="off" spellCheck={false} /></label>
          <label>App secret<input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={st.configured ? 'leave empty to keep the saved secret' : ''} autoComplete="new-password" /></label>
          <label className="wide">Callback URL<input value={callback} onChange={(e) => setCallback(e.target.value)} spellCheck={false} /></label>
        </div>
        <button type="button" className="sch-primary" disabled={busy || (!key && !st.configured)} onClick={saveKeys}>Save keys</button>

        <h4>2. Log in to Schwab (repeat when the login lapses)</h4>
        <button type="button" className="sch-login" disabled={!authUrl || busy} onClick={() => window.open(authUrl!, '_blank', 'noopener')}>Log in with Schwab ↗</button>
        {st.autoCallback ? (
          <p className="sch-help">Opens Schwab's login in a new tab. Log in, accept the terms, and the app finishes the connection by itself. The first time, your browser warns about the certificate of <code>{st.autoCallbackUrl}</code> (it is this app listening on your own computer): choose Advanced, then Proceed. This screen turns green when it is done. Your Schwab app must have exactly <code>{st.autoCallbackUrl}</code> as its callback URL.</p>
        ) : (
          <p className="sch-help">Automatic capture needs the callback URL <code>{st.autoCallbackUrl}</code> (set it above and in your Schwab app). With your current callback, log in and then paste the address the browser ends on below.</p>
        )}
        <details className="sch-manual" open={!st.autoCallback}>
          <summary>Finished on a page that did not load? Paste its address</summary>
          <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={3} placeholder="https://127.0.0.1:8182/callback?code=...&session=..." spellCheck={false} />
          <div className="sch-row">
            <button type="button" className="sch-primary" disabled={busy || !pasted.trim() || !st.configured} onClick={connect}>Connect</button>
          </div>
        </details>
        {(st.connected || st.expired) && <div className="sch-row"><button type="button" className="sch-ghost" disabled={busy} onClick={disconnect}>Disconnect</button></div>}
        <p className="sch-help">Schwab keeps a login alive for about 7 days (the counter above shows the real time left) and gives no way to extend it. The login code is valid for only a few minutes.</p>
        {msg && <div className={`sch-msg ${/saved|connected/i.test(msg) && !/refused|error/i.test(msg) ? 'ok' : 'bad'}`}>{msg}</div>}
      </div>
    </div>
  );
};
