import React, { useEffect, useRef, useState } from 'react';
import { DATA_BACK, bridgeAddress, bridgeMode, bridgePaired, bridgeSettings, bridgeState, bridgeVersion, checkBridge, onBridge, pairBridge, unpairBridge, type BridgeState, cleanAddress, dropOffer, phoneOffer } from './bridge';
import { PhoneAccessPanel } from './PhoneAccess';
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

interface Latest { version: string; file: string }
/** The bridge the site offers now, and whether the running one is older. Looked up again every half hour and after a bridge restart. */
const useBridgeUpdate = (): { latest: Latest | null; running: string; old: boolean } => {
  const [running, setRunning] = useState(bridgeVersion);
  useEffect(() => onBridge(() => setRunning(bridgeVersion())), []);
  const [latest, setLatest] = useState<Latest | null>(null);
  useEffect(() => {
    if (!bridgeMode) return;
    const load = () => fetch('/bridge/version.json', { cache: 'no-cache' }).then((r) => r.json()).then(setLatest).catch(() => undefined);
    void load();
    const t = setInterval(load, 1_800_000);
    return () => clearInterval(t);
  }, [running]);
  return { latest, running, old: !!latest?.version && !!running && running !== latest.version };
};

/** Keeps an eye on the bridge. The page starts afresh after pairing; when a paired bridge comes back, the open page carries on. */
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
  const away = useRef(false);
  useEffect(() => {
    if (!bridgeMode) return;
    if (state === 'unpaired') setMissed(true);
    if (state === 'none') away.current = true;
    if (state !== 'ready') return;
    if (missed) window.location.reload();
    else if (away.current) {
      away.current = false;
      window.dispatchEvent(new Event(DATA_BACK));
    }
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

/** Phones, and any browser away from the computer that runs the bridge: its private address and a code */
const FromAfar: React.FC<{ state: BridgeState; run: (f: () => Promise<unknown>, done?: string) => Promise<void>; busy: boolean }> = ({ state, run, busy }) => {
  const [offer] = useState(phoneOffer);
  const [address, setAddress] = useState(offer?.address ?? bridgeAddress());
  const [code, setCode] = useState(offer?.code ?? '');
  const at = cleanAddress(address);
  return (
    <>
      {bridgePaired() && state !== 'ready' && !offer && <div className="sch-status warn">Your computer does not answer. Check that it is on and awake with the data bridge running, and that Tailscale is connected on both devices. This page connects again by itself.</div>}
      {offer
        ? <div className="sch-status">Filled in from the code you scanned. Only continue if it came from your own computer.</div>
        : <ol className="br-steps">
            <li>Install <b>Tailscale</b> on this device and on your computer, and sign in to both with the same account.</li>
            <li>On your computer, open this site, then <b>Data &gt; Data bridge &gt; Use it on your phone</b>.</li>
            <li>Scan the code shown there with this device's camera, or type the address and code here.</li>
          </ol>}
      <form className="br-afar" onSubmit={(e) => { e.preventDefault(); if (at) void run(async () => { await pairBridge(code, at); dropOffer(); window.location.reload(); }); }}>
        <label>Address<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="my-pc.tail1234.ts.net" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url" /></label>
        <label>Pairing code<input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} /></label>
        <button type="submit" className="sch-primary" disabled={busy || !at || code.trim().length < 8}>{busy ? 'Connecting…' : 'Connect'}</button>
      </form>
      <p className="sch-help">The first connection can take a little longer. If your browser asks to let this site reach devices on your network, choose Allow.</p>
    </>
  );
};

export const BridgeDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const state = useBridge();
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const { latest, running, old: outdated } = useBridgeUpdate();
  const [alpha, setAlpha] = useState('');
  const [hasAlpha, setHasAlpha] = useState(false);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  const [afar, setAfar] = useState(() => PHONE || SAFARI || !!bridgeAddress() || !!phoneOffer());
  useEffect(() => {
    if (afar && !bridgePaired()) return;
    void checkBridge();
    const t = setInterval(() => void checkBridge(), 3000);
    return () => clearInterval(t);
  }, [afar]);
  useEffect(() => { if (state === 'ready' && !bridgeAddress()) bridgeSettings().then((s) => setHasAlpha(s.alphaKey)).catch(() => undefined); }, [state]);

  const run = async (f: () => Promise<unknown>, done = '') => {
    setBusy(true); setMsg('');
    try { await f(); setMsg(done); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const command = latest ? `curl -fsSL -o ~/${latest.file} ${window.location.origin}/bridge/${latest.file} && node ~/${latest.file}` : '';
  const old = state === 'ready' && outdated;

  return (
    <div className="sch-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sch-dialog" role="dialog" aria-label="Connect your data">
        <div className="sch-head"><h3>Connect your data</h3><button type="button" className="sch-x" onClick={onClose} aria-label="Close">×</button></div>
        <p className="sch-lead">Prices come from your own Schwab developer app or your own Moomoo account. A small free program, the data bridge, runs on your computer and passes them to this page. Your keys and logins stay on your computer.</p>

        {SAFARI && !PHONE && state !== 'ready' && <div className="sch-status warn">Safari does not let a website talk to a program on the same computer. Use Chrome, Edge or Firefox here, or connect to a bridge through Tailscale below.</div>}
        {state === 'ready' && bridgeAddress() && !phoneOffer() ? (
          <>
            <div className="sch-status ok">Connected to the data bridge on your computer, {bridgeAddress().replace(/\..*/, '')}.</div>
            {old && <div className="sch-status warn">The bridge on your computer is an older version ({running}; the newest is {latest!.version}). On the computer, open this site, then <b>Data &gt; Data bridge</b>, download it again and open the new file.</div>}
            {!old && <p className="sch-help">Bridge version {running || 'unknown'}{latest && !old && running ? ' (the newest)' : ''}</p>}
            <p className="sch-help">Your computer must stay on and awake, with the bridge running and Tailscale connected on both devices. Schwab logins and data sources are changed on the computer.</p>
            <div className="sch-row"><button type="button" className="sch-ghost" disabled={busy} onClick={() => void run(unpairBridge)}>Disconnect this device</button></div>
          </>
        ) : afar ? (
          <FromAfar state={state} run={run} busy={busy} />
        ) : state === 'ready' ? (
          <>
            <div className="sch-status ok">Connected to the data bridge on this computer.</div>
            {old
              ? <div className="sch-status warn">This bridge is an older version ({running}; the newest is {latest!.version}). Download it again below and open the new file: it takes over from the old one. Delete older downloads first, because each file starts its own version.</div>
              : <p className="sch-help">Bridge version {running || 'unknown'}{latest && !old && running ? ' (the newest)' : ''}</p>}
            <p className="sch-help">Next, open <b>Data</b> in the top bar to log in to Schwab. Moomoo is found by itself while OpenD is running.</p>
            <h4>Congress trades (optional)</h4>
            <p className="sch-help">These need a free key from alphavantage.co. It is kept by the bridge on this computer.</p>
            <div className="sch-grid"><label className="wide">Alpha Vantage key<input type="password" autoComplete="off" value={alpha} placeholder={hasAlpha ? 'saved' : ''} onChange={(e) => setAlpha(e.target.value)} /></label></div>
            <div className="sch-row">
              <button type="button" className="sch-primary" disabled={busy || !alpha.trim()} onClick={() => void run(async () => { setHasAlpha((await bridgeSettings({ alphaKey: alpha })).alphaKey); setAlpha(''); }, 'Saved on this computer.')}>Save key</button>
              <button type="button" className="sch-ghost" disabled={busy} onClick={() => void run(unpairBridge)}>Disconnect this browser</button>
            </div>
            {!old && <PhoneAccessPanel />}
            {WINDOWS && !old && BACKGROUND}
          </>
        ) : null}

        {!afar && (state !== 'ready' || old) && (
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
        {!afar && state !== 'ready' && (
          <>
            <h4>2. Enter the pairing code</h4>
            <p className="sch-help">{state === 'unpaired' ? 'The bridge is running. Type the code shown in its window or menu.' : 'Waiting for the bridge… If your browser asks to let this site reach devices or apps on your computer or local network, choose Allow.'}</p>
            <form className="br-code" onSubmit={(e) => { e.preventDefault(); void run(() => pairBridge(code)); }}>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" aria-label="Pairing code" autoComplete="off" spellCheck={false} maxLength={12} />
              <button type="submit" className="sch-primary" disabled={busy || state !== 'unpaired' || code.trim().length < 8}>Connect</button>
            </form>
            <button type="button" className="br-link" onClick={() => { setMsg(''); setAfar(true); }}>The bridge runs on another computer</button>
          </>
        )}
        {afar && !PHONE && !SAFARI && state !== 'ready' && <button type="button" className="br-link" onClick={() => { setMsg(''); dropOffer(); void unpairBridge(); setAfar(false); }}>The bridge runs on this computer</button>}
        {msg && <div className={`sch-msg ${/^saved/i.test(msg) ? 'ok' : 'bad'}`} role="status">{msg}</div>}
      </div>
    </div>
  );
};

/** Top bar, hosted site only: shown until the bridge is connected */
export const ConnectButton: React.FC = () => {
  const state = useBridgeWatch();
  const { old } = useBridgeUpdate();
  const [open, setOpen] = useState(() => !!phoneOffer() || state === 'none' && !bridgePaired() && !PHONE && sessionStorage.getItem('bridgeAsked') !== '1');
  useEffect(() => { if (open) sessionStorage.setItem('bridgeAsked', '1'); }, [open]);
  return (
    <>
      {state !== 'ready' && state !== 'checking' && (
        <button type="button" className="ws-menu-btn br-connect" onClick={() => setOpen(true)} title={bridgePaired() ? 'The data bridge does not answer' : 'Connect your Schwab or Moomoo prices'}>
          {bridgePaired() ? 'Bridge is off' : 'Connect data'}
        </button>
      )}
      {state === 'ready' && old && (
        <button type="button" className="ws-menu-btn br-connect br-old" onClick={() => setOpen(true)} title="The data bridge on your computer is an older version">Update bridge</button>
      )}
      {open && <BridgeDialog onClose={() => { dropOffer(); setOpen(false); }} />}
    </>
  );
};
