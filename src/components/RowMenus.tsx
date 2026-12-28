import React, { useEffect, useRef, useState } from 'react';

/** A small button that opens a popover next to it (fixed to the screen, so a scrolling table cannot clip it) */
const usePopover = () => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const btn = useRef<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  const toggle = () => {
    const r = btn.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.min(r.left, window.innerWidth - 200), y: r.bottom + 4 > window.innerHeight - 170 ? Math.max(8, r.top - 170) : r.bottom + 4 });
    setOpen((v) => !v);
  };
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    // a phone scrolls the page when its keyboard opens: that must not close the box being typed in
    const close = () => { if (!pop.current?.contains(document.activeElement)) setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);
  return { open, setOpen, pos, btn, pop, toggle };
};

/** "Sell ▾": sell 25%, 50% or 75% of a position (the Sell all button next to it sells everything) */
export const SellMenu: React.FC<{ quantity: number; onSell: (qty: number) => void; label?: string }> = ({ quantity, onSell, label = 'Sell' }) => {
  const p = usePopover();
  return (
    <>
      <button type="button" ref={p.btn} className="ps-action" title="Sell part of this position" onClick={p.toggle} aria-haspopup="menu" aria-expanded={p.open}>
        {label} ▾
      </button>
      {p.open && (
        <div ref={p.pop} className="ps-pop" style={{ left: p.pos.x, top: p.pos.y }} role="menu">
          {[25, 50, 75].map((pc) => {
            const qty = Math.round((quantity * pc) / 100);
            return (
              <button key={pc} type="button" role="menuitem" disabled={qty < 1 || qty >= quantity} onClick={() => { p.setOpen(false); onSell(qty); }}>
                Sell {pc}% <small>({qty >= 1 ? qty : '–'})</small>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
};

/** "Buy ▾": add to a position (dollar-cost averaging) at the current price, by a quantity or a share of the current size */
export const BuyMenu: React.FC<{ quantity: number; price: number; unit: number; onBuy: (qty: number) => void }> = ({ quantity, price, unit, onBuy }) => {
  const p = usePopover();
  const [qty, setQty] = useState('1');
  const n = Math.floor(Number(qty));
  const cost = Number.isFinite(n) && n > 0 ? n * price * unit : 0;
  return (
    <>
      <button type="button" ref={p.btn} className="ps-action ps-buy" title="Buy more at the current price (averages your cost)" onClick={p.toggle} aria-haspopup="dialog" aria-expanded={p.open}>
        Buy ▾
      </button>
      {p.open && (
        <div ref={p.pop} className="ps-pop ps-buy-pop" style={{ left: p.pos.x, top: p.pos.y }} role="dialog" aria-label="Buy more">
          <div className="ps-pop-title">Buy more at {price.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}</div>
          <div className="ps-pop-presets">
            {[25, 50, 100].map((pc) => (
              <button key={pc} type="button" onClick={() => setQty(String(Math.max(1, Math.round((quantity * pc) / 100))))}>+{pc}%</button>
            ))}
          </div>
          <label className="ps-pop-qty">Qty <input type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} /></label>
          <div className="ps-pop-cost">Cost {cost.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}</div>
          <button type="button" className="ps-pop-go" disabled={!(n > 0)} onClick={() => { p.setOpen(false); onBuy(n); }}>Buy {n > 0 ? n : ''}</button>
        </div>
      )}
    </>
  );
};

/** "Exit": take-profit and stop-loss for an option, as prices of the contract; both sell every contract when a real quote reaches them */
export const ExitMenu: React.FC<{ price: number; paid: number; takeProfit?: number; stopLoss?: number; onSet: (tp?: number, sl?: number) => void }> = ({ price, paid, takeProfit, stopLoss, onSet }) => {
  const p = usePopover();
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [err, setErr] = useState('');
  const set = !!takeProfit || !!stopLoss;
  const open = () => {
    setTp(takeProfit ? String(takeProfit) : '');
    setSl(stopLoss ? String(stopLoss) : '');
    setErr('');
    p.toggle();
  };
  const save = () => {
    const t = parseFloat(tp) || undefined, s = parseFloat(sl) || undefined;
    if (t && t <= price) return setErr(`Take profit must be above the current $${price.toFixed(2)}`);
    if (s && s >= price) return setErr(`Stop loss must be below the current $${price.toFixed(2)}`);
    p.setOpen(false);
    onSet(t, s);
  };
  const pct = (v: string) => (parseFloat(v) > 0 && paid > 0 ? `${((parseFloat(v) / paid - 1) * 100).toFixed(0)}% on what you paid` : '');
  return (
    <>
      <button type="button" ref={p.btn} className={`ps-action ${set ? 'ps-exit-on' : ''}`} title="Take profit and stop loss for this contract" onClick={open} aria-haspopup="dialog" aria-expanded={p.open}>
        {set ? `TP ${takeProfit ? takeProfit.toFixed(2) : '–'} / SL ${stopLoss ? stopLoss.toFixed(2) : '–'}` : 'TP / SL'}
      </button>
      {p.open && (
        <div ref={p.pop} className="ps-pop ps-buy-pop" style={{ left: p.pos.x, top: p.pos.y }} role="dialog" aria-label="Take profit and stop loss">
          <div className="ps-pop-title">Sell all when the contract reaches</div>
          <label className="ps-pop-qty">Profit <input type="number" min={0} step={0.01} value={tp} placeholder="price" onChange={(e) => setTp(e.target.value)} /></label>
          <small>{pct(tp)}</small>
          <label className="ps-pop-qty">Stop <input type="number" min={0} step={0.01} value={sl} placeholder="price" onChange={(e) => setSl(e.target.value)} /></label>
          <small>{pct(sl)}</small>
          {err && <div className="ps-pop-err" role="alert">{err}</div>}
          <button type="button" className="ps-pop-go" onClick={save}>Save</button>
          {set && <button type="button" className="ps-pop-clear" onClick={() => { p.setOpen(false); onSet(undefined, undefined); }}>Remove both</button>}
          <small>Needs live option quotes and the app open.</small>
        </div>
      )}
    </>
  );
};
