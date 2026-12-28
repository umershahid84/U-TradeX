import React, { useEffect, useState } from 'react';
import { bridgeMode, bridgePaired, bridgeSettings, bridgeState, bridgeVersion, checkBridge, onBridge, pairBridge, unpairBridge, type BridgeState } from './bridge';
import './cloud.css';

const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
const PHONE = /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const SAFARI = /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox/.test(ua);
const WINDOWS = /Windows/.test(ua);

export const useBridge = (): BridgeState => {
  const [s, set] = useState(bridgeState);
  useEffect(() => onBridge(() => set(bridgeState())), []);
  return s;
};

/** Keeps an eye on the bridge; the page starts afresh once data becomes available */
export const useBridgeWatch = () => {
  const state = useBridge();
  const [first] = useState(() => bridgePaired());
  useEffect(() => {
    if (!bridgeMode || !bridgePaired()) return;
    void checkBridge();
    const t = setInterval(() => void checkBridge(), 10_000);
    return () => clearInterval(t);
  }, [state]);
  const [missed, setMissed] = useState(!first);
  useEffect(() => {
    if (state === 'none' || state === 'unpaired') setMissed(true);
    if (state === 'ready' && missed && bridgeMode) window.location.reload();
  }, [state, missed]);
  return state;
};

const BACKGROUND = (
  <details className="br-bg">
    <summary>No window: start it with Windows</summary>
    <p className="sch-help">This file runs the bridge in the background and starts it each time you sign in to Windows. It opens a small menu with the pairing code. Find the menu again in the Start menu as <b>U-TradeX data bridge</b>, to see a new code, stop it or switch it off.</p>
    <a className="sch-login br-get" href="/bridge/U-TradeX-bridge-background.bat" download>Download background version</a>
  </details>
);

export const BridgeDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const state = useBridge();
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [latest, setLatest] = useState<{ version: string; file: string } | null>(null);
  const [alpha, setAlpha] = useState('');
  const [hasAlpha, setHasAlpha] = useState(false);

  useEffect(() => {
    fetch('/bridge/version.json').then((r) => r.json()).then(setLatest).catch(() => undefined);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  useEffect(() => {
    if (PHONE || SAFARI) return;
    void checkBridge();
    const t = setInterval(() => void checkBridge(), 3000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { if (state === 'ready') bridgeSettings().then((s) => setHasAlpha(s.alphaKey)).catch(() => undefined); }, [state]);

  const run = async (f: () => Promise<unknown>, done = '') => {
    setBusy(true); setMsg('');
    try { await f(); setMsg(done); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const command = latest ? `curl -fsSL -o ~/${latest.file} ${window.location.origin}/bridge/${latest.file} && node ~/${latest.file}` : '';
  const old = state === 'ready' && latest && bridgeVersion() && bridgeVersion() !== latest.version;

  return (
    <div className="sch-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sch-dialog" role="dialog" aria-label="Connect your data">
        <div className="sch-head"><h3>Connect your data</h3><button type="button" className="sch-x" onClick={onClose} aria-label="Close">×</button></div>
        <p className="sch-lead">Prices come from your own Schwab developer app or your own Moomoo account. A small free program, the data bridge, runs on your computer and passes them to this page. Your keys and logins stay on your computer.</p>

        {PHONE ? (
          <div className="sch-status warn">The data bridge needs a computer, so live prices are not available on a phone or tablet. You can still see your account, settings and saved backtests here.</div>
        ) : SAFARI ? (
          <div className="sch-status warn">Safari does not let a website talk to a program on your computer. Open this site in Chrome, Edge or Firefox instead.</div>
        ) : state === 'ready' ? (
          <>
            <div className="sch-status ok">Connected to the data bridge on this computer.</div>
            {old && <p className="sch-help">A newer version is available: close the bridge window, download it again below and start it.</p>}
            <p className="sch-help">Next, open <b>Data</b> in the top bar to log in to Schwab. Moomoo is found by itself while OpenD is running.</p>
            <h4>Congress trades (optional)</h4>
            <p className="sch-help">These need a free key from alphavantage.co. It is kept by the bridge on this computer.</p>
            <div className="sch-grid"><label className="wide">Alpha Vantage key<input type="password" autoComplete="off" value={alpha} placeholder={hasAlpha ? 'saved' : ''} onChange={(e) => setAlpha(e.target.value)} /></label></div>
            <div className="sch-row">
              <button type="button" className="sch-primary" disabled={busy || !alpha.trim()} onClick={() => void run(async () => { setHasAlpha((await bridgeSettings({ alphaKey: alpha })).alphaKey); setAlpha(''); }, 'Saved on this computer.')}>Save key</button>
              <button type="button" className="sch-ghost" disabled={busy} onClick={() => void run(unpairBridge)}>Disconnect this browser</button>
            </div>
            {WINDOWS && !old && BACKGROUND}
          </>
        ) : null}

        {!PHONE && !SAFARI && (state !== 'ready' || old) && (
          <>
            <h4>1. Start the data bridge</h4>
            {WINDOWS ? (
              <>
                <a className="sch-login br-get" href="/bridge/U-TradeX-bridge.bat" download>Download for Windows</a>
                <p className="sch-help">Open the downloaded file. Windows may say it does not know it: choose <b>More info</b>, then <b>Run anyway</b>. It needs Node.js (free) and opens its download page if you do not have it.</p>
              </>
            ) : (
              <>
                <p className="sch-help">With Node.js 20 or newer installed (nodejs.org), run this in a terminal:</p>
                <pre className="br-cmd">{command || 'The download is not available on this copy of the site.'}</pre>
              </>
            )}
            <p className="sch-help">Keep its window open while you use U-TradeX.</p>
            {WINDOWS && BACKGROUND}
          </>
        )}
        {!PHONE && !SAFARI && state !== 'ready' && (
          <>
            <h4>2. Enter the pairing code</h4>
            <p className="sch-help">{state === 'unpaired' ? 'The bridge is running. Type the code shown in its window or menu.' : 'Waiting for the bridge… If your browser asks to let this site reach devices or apps on your computer or local network, choose Allow.'}</p>
            <form className="br-code" onSubmit={(e) => { e.preventDefault(); void run(() => pairBridge(code)); }}>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" aria-label="Pairing code" autoComplete="off" spellCheck={false} maxLength={12} />
              <button type="submit" className="sch-primary" disabled={busy || state !== 'unpaired' || code.trim().length < 8}>Connect</button>
            </form>
          </>
        )}
        {msg && <div className={`sch-msg ${/^saved/i.test(msg) ? 'ok' : 'bad'}`} role="status">{msg}</div>}
      </div>
    </div>
  );
};

/** Top bar, hosted site only: shown until the bridge is connected */
export const ConnectButton: React.FC = () => {
  const state = useBridgeWatch();
  const [open, setOpen] = useState(() => state === 'none' && !bridgePaired() && !PHONE && sessionStorage.getItem('bridgeAsked') !== '1');
  useEffect(() => { if (open) sessionStorage.setItem('bridgeAsked', '1'); }, [open]);
  return (
    <>
      {state !== 'ready' && state !== 'checking' && (
        <button type="button" className="ws-menu-btn br-connect" onClick={() => setOpen(true)} title={bridgePaired() ? 'The data bridge is not running on this computer' : 'Connect your Schwab or Moomoo prices'}>
          {bridgePaired() ? 'Bridge is off' : 'Connect data'}
        </button>
      )}
      {open && <BridgeDialog onClose={() => setOpen(false)} />}
    </>
  );
};
