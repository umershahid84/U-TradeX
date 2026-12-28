import React, { useEffect, useState } from 'react';
import { phoneAccess, phoneLink, type PhoneAccess } from './bridge';

/** A QR code as one drawing. Always dark on white with a margin, or cameras cannot read it. */
const Qr: React.FC<{ text: string }> = ({ text }) => {
  const [path, setPath] = useState<{ d: string; n: number } | null>(null);
  useEffect(() => {
    let live = true;
    void import('qrcode-generator').then(({ default: make }) => {
      const q = make(0, 'M');
      q.addData(text);
      q.make();
      const n = q.getModuleCount();
      let d = '';
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
      if (live) setPath({ d, n: n + 8 });
    });
    return () => { live = false; };
  }, [text]);
  return path && <svg className="br-qr" viewBox={`0 0 ${path.n} ${path.n}`} shapeRendering="crispEdges" role="img" aria-label="Code to scan with your phone"><rect width={path.n} height={path.n} fill="#fff" /><path d={path.d} fill="#000" /></svg>;
};

/** On the computer, in the data bridge dialog: lets the user's own phone reach this bridge through Tailscale */
export const PhoneAccessPanel: React.FC = () => {
  const [v, setV] = useState<PhoneAccess | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    // a code works once: show the new one after a phone has used it
    const look = () => phoneAccess().then((x) => live && setV((old) => (old?.approve && !x.on ? old : x))).catch(() => undefined);
    void look();
    const t = setInterval(look, 5000);
    return () => { live = false; clearInterval(t); };
  }, []);
  const change = async (on: boolean) => {
    setBusy(true);
    setErr('');
    try { setV(await phoneAccess(on)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  if (!v) return null;
  return (
    <details className="br-bg">
      <summary>Use it on your phone</summary>
      {v.on && v.address && v.code ? (
        <>
          <p className="sch-help">With Tailscale connected on your phone (same account as here), scan this with its camera. Sign in to this site there if asked, then press <b>Connect</b>.</p>
          <div className="br-phone">
            <Qr text={phoneLink({ address: v.address, code: v.code })} />
            <dl><dt>Address</dt><dd>{v.address}</dd><dt>Pairing code</dt><dd>{v.code}</dd></dl>
          </div>
          <p className="sch-help">Each code works once. Keep this computer on and awake while you use your phone.</p>
          <button type="button" className="sch-ghost" disabled={busy} onClick={() => void change(false)}>Switch off phone access</button>
        </>
      ) : (
        <>
          <p className="sch-help">Your phone gets the same prices through <b>Tailscale</b>, a separate app that privately links your own devices. Nothing is opened to the internet, and your keys stay on this computer.</p>
          <ol className="br-steps">
            <li>Install Tailscale from <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">tailscale.com/download</a> on this computer and on your phone. Sign in to both with the same account.</li>
            <li>Switch on phone access here.</li>
          </ol>
          {v.approve && /^https:\/\/login\.tailscale\.com\//.test(v.approve) && (
            <div className="sch-status warn">Tailscale asks you to allow this once: <a href={v.approve} target="_blank" rel="noreferrer">open its page</a>, approve, then press the button again. This also gives your computer a certificate, which puts its Tailscale name in a public list (the name only).</div>
          )}
          <button type="button" className="sch-primary" disabled={busy} onClick={() => void change(true)}>{busy ? 'Asking Tailscale…' : 'Switch on phone access'}</button>
        </>
      )}
      {err && <div className="sch-msg bad" role="alert">{err}</div>}
    </details>
  );
};
