import React, { useEffect, useMemo, useRef, useState } from 'react';
import './PnLCardDialog.css';

export type CardTheme = 'dark' | 'light';

interface Props {
  title: string;
  /** Without the date and .png */
  fileName: string;
  /** Draws the card; keep it stable (useCallback) so the preview is only redrawn when the card changes */
  render: (theme: CardTheme) => HTMLCanvasElement;
  onClose: () => void;
}

/** Preview of a shareable card with download, share and copy */
export const CardDialog: React.FC<Props> = ({ title, fileName, render, onClose }) => {
  const [theme, setTheme] = useState<CardTheme>(() => {
    try { return localStorage.getItem('pnlCardTheme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  const [note, setNote] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const canvas = useMemo(() => render(theme), [render, theme]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    canvas.className = 'pnl-card-canvas';
    el.replaceChildren(canvas);
  }, [canvas]);
  useEffect(() => {
    try { localStorage.setItem('pnlCardTheme', theme); } catch { /* storage unavailable */ }
  }, [theme]);
  useEffect(() => {
    // capture: Escape closes the card, not the full-screen dashboard behind it
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const file = `${fileName}-${new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })}.png`;
  const toBlob = () => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  const flash = (m: string) => { setNote(m); setTimeout(() => setNote(''), 2500); };

  const download = async () => {
    const blob = await toBlob();
    if (!blob) return flash('Could not create the image');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const canShareFiles = typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
  const share = async () => {
    const blob = await toBlob();
    if (!blob) return flash('Could not create the image');
    const f = new File([blob], file, { type: 'image/png' });
    try {
      if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: `U-TradeX ${title}` });
      else await download();
    } catch { /* share sheet dismissed */ }
  };
  const copy = async () => {
    try {
      // the image is handed over as a promise: Safari only allows a copy started directly by the click
      const png = toBlob().then((b) => b ?? Promise.reject(new Error('no image')));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      flash('Image copied to the clipboard');
    } catch {
      flash('Copy is not supported here, use Download');
    }
  };

  return (
    <div className="pnl-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pnl-dialog" role="dialog" aria-label={title}>
        <div className="pnl-head">
          <strong>{title}</strong>
          <button type="button" className="pnl-x" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div ref={host} className="pnl-preview" style={{ aspectRatio: `${canvas.width} / ${canvas.height}` }} />
        <div className="pnl-options">
          <label>Style{' '}
            <select value={theme} onChange={(e) => setTheme(e.target.value as CardTheme)}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </label>
        </div>
        <div className="pnl-actions">
          <button type="button" className="primary" onClick={download}>⬇ Download</button>
          {canShareFiles && <button type="button" onClick={share}>📤 Share</button>}
          <button type="button" onClick={copy}>📋 Copy image</button>
        </div>
        {note && <div className="pnl-note" role="status">{note}</div>}
      </div>
    </div>
  );
};
