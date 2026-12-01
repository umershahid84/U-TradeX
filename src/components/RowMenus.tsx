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
    const close = () => setOpen(false);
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
