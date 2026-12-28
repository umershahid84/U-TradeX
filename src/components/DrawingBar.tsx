import React, { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { DRAW_COLORS, Drawing, roundPrice } from '../utils/drawings';
import { useDraggable } from '../hooks/useDraggable';
import './DrawingBar.css';

interface Props {
  drawing: Drawing;
  onChange: (patch: Partial<Drawing>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

const LINES: { v: 0 | 1 | 2; dash: string; label: string }[] = [
  { v: 0, dash: '', label: 'Solid line' }, { v: 2, dash: '6 4', label: 'Dashed line' }, { v: 1, dash: '0.1 5', label: 'Dotted line' },
];
const EXTEND = ['Not extended', 'Extended to the right', 'Extended both ways'];

/** The bar over the chart while a drawing is selected: its colour, line, price, lock, copy and delete */
export const DrawingBar: React.FC<Props> = ({ drawing: d, onChange, onDuplicate, onDelete }) => {
  const drag = useDraggable('drawingBar');
  const [colors, setColors] = useState(false);
  const [price, setPrice] = useState(String(d.a.p));
  useEffect(() => setPrice(String(d.a.p)), [d.id, d.a.p]);
  useEffect(() => setColors(false), [d.id]);
  const line = LINES.find((l) => l.v === d.line)!;
  const setLevel = () => {
    const p = roundPrice(Number(price));
    if (Number.isFinite(p) && p > 0 && p !== d.a.p) onChange({ a: { ...d.a, p }, b: { ...d.b, p } });
    else setPrice(String(d.a.p));
  };
  return (
    <div className="draw-bar" ref={drag.ref} style={drag.style} role="toolbar" aria-label="Selected drawing">
      <span className="db-grip" {...drag.handleProps} title="Drag to move this bar">⠿</span>
      <div className="db-color">
        <button type="button" onClick={() => setColors((v) => !v)} title="Colour" aria-label="Colour" aria-expanded={colors}><i style={{ background: d.color }} /></button>
        {colors && (
          <div className="db-swatches">
            {DRAW_COLORS.map((c) => (
              <button key={c} type="button" className={c === d.color ? 'on' : ''} aria-label={`Colour ${c}`} onClick={() => { onChange({ color: c }); setColors(false); }}><i style={{ background: c }} /></button>
            ))}
          </div>
        )}
      </div>
      <button type="button" onClick={() => onChange({ width: (d.width % 4) + 1 })} title={`Thickness ${d.width}: click to change`} aria-label={`Thickness ${d.width}`}>
        <svg width="20" height="16" viewBox="0 0 20 16" aria-hidden><path d="M2 8h16" stroke="currentColor" strokeWidth={d.width} /></svg>
      </button>
      <button type="button" onClick={() => onChange({ line: LINES[(LINES.indexOf(line) + 1) % 3].v })} title={`${line.label}: click to change`} aria-label={line.label}>
        <svg width="20" height="16" viewBox="0 0 20 16" aria-hidden><path d="M2 8h16" stroke="currentColor" strokeWidth="2" strokeDasharray={line.dash} strokeLinecap={d.line === 1 ? 'round' : 'butt'} /></svg>
      </button>
      {(d.kind === 'trendline' || d.kind === 'fibonacci') && (
        <button type="button" className={d.extend ? 'on' : ''} onClick={() => onChange({ extend: ((d.extend + 1) % 3) as 0 | 1 | 2 })} title={`${EXTEND[d.extend]}: click to change`} aria-label={EXTEND[d.extend]}>
          {d.extend === 0 ? '•—•' : d.extend === 1 ? '•—→' : '←—→'}
        </button>
      )}
      {d.kind === 'horizontal' && (
        <input value={price} inputMode="decimal" aria-label="Price" title="Exact price" disabled={d.locked} onChange={(e) => setPrice(e.target.value)} onBlur={setLevel} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
      )}
      <button type="button" className={d.locked ? 'on' : ''} onClick={() => onChange({ locked: !d.locked })} title={d.locked ? 'Unlock' : 'Lock in place'} aria-label={d.locked ? 'Unlock' : 'Lock in place'} aria-pressed={!!d.locked}><Icon name={d.locked ? 'lock' : 'unlock'} size={16} /></button>
      <button type="button" onClick={onDuplicate} title="Make a copy" aria-label="Make a copy"><Icon name="copy" size={16} /></button>
      <button type="button" className="db-del" onClick={onDelete} title="Delete (Del)" aria-label="Delete drawing"><Icon name="trash" size={16} /></button>
    </div>
  );
};
