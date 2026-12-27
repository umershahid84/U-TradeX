import React, { useMemo, useState } from 'react';
import type { GatekeeperData } from '../hooks/useGatekeeper';
import { fmtMoney, gexProfile } from '../utils/gatekeeper';

const W = 340, H = 240, L = 8, R = 8, T = 26, B = 22;

const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : `${Math.round(a)}`;
};

/** Gamma exposure by strike for one expiry (or the next few together): call and put bars, the running total, walls, flip, last price and max pain */
export const GexChart: React.FC<{ d: GatekeeperData }> = ({ d }) => {
  const expiries = useMemo(() => Object.keys(d.chains).sort(), [d.chains]);
  const [expiry, setExpiry] = useState<string>('all');
  const [range, setRange] = useState(0.1);
  const chosen = expiry === 'all' || !d.chains[expiry] ? expiries.slice(0, 4) : [expiry];
  const prof = useMemo(
    () => gexProfile(chosen.map((e) => d.chains[e]).filter(Boolean), d.spot, range),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [d.chains, d.spot, range, expiry]
  );

  if (!prof) return <div className="gk-note">No strike data for this expiry.</div>;
  const rows = prof.rows;
  const lo = rows[0].strike, hi = rows[rows.length - 1].strike;
  const x = (k: number) => L + ((k - lo) / Math.max(hi - lo, 1e-9)) * (W - L - R);
  const mid = T + (H - T - B) / 2;
  const half = (H - T - B) / 2;
  const maxBar = Math.max(...rows.map((r) => Math.max(r.call, -r.put)), 1);
  const maxAgg = Math.max(...rows.map((r) => Math.abs(r.aggregate)), 1);
  const yBar = (v: number) => mid - (v / maxBar) * half;
  const yAgg = (v: number) => mid - (v / maxAgg) * half;
  const bw = Math.max(2, Math.min(14, ((W - L - R) / rows.length) * 0.7));
  const line = rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.strike).toFixed(1)},${yAgg(r.aggregate).toFixed(1)}`).join('');
  const inRange = (v: number | null) => v !== null && v >= lo && v <= hi;
  const label = (e: string) => new Date(`${e}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

  return (
    <div className="gk-chart">
      <div className="gk-chart-ctl">
        <label>Expiration
          <select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
            <option value="all">Next {Math.min(4, expiries.length)} together</option>
            {expiries.map((e) => <option key={e} value={e}>{label(e)}</option>)}
          </select>
        </label>
        <label>Strikes
          <select value={range} onChange={(e) => setRange(parseFloat(e.target.value))}>
            <option value={0.05}>±5%</option><option value={0.1}>±10%</option><option value={0.2}>±20%</option><option value={0.4}>±40%</option>
          </select>
        </label>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="gk-svg" role="img" aria-label="Gamma exposure by strike">
        <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="var(--bg2)" />
        <line x1={L} x2={W - R} y1={mid} y2={mid} stroke="var(--line2)" />
        {rows.map((r) => (
          <g key={r.strike}>
            {r.call > 0 && <rect x={x(r.strike) - bw / 2} y={yBar(r.call)} width={bw} height={mid - yBar(r.call)} fill="var(--up)" />}
            {r.put < 0 && <rect x={x(r.strike) - bw / 2} y={mid} width={bw} height={yBar(r.put) - mid} fill="var(--down)" />}
          </g>
        ))}
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
        {inRange(prof.flip) && <line x1={x(prof.flip!)} x2={x(prof.flip!)} y1={T} y2={H - B} stroke="var(--warn)" strokeWidth="1.5" />}
        <line x1={x(d.spot)} x2={x(d.spot)} y1={T} y2={H - B} stroke="var(--muted)" strokeDasharray="3 3" />
        {inRange(prof.callWall) && <text x={x(prof.callWall!)} y={T + 22} fill="var(--up)" fontSize="9" textAnchor={x(prof.callWall!) > W * 0.7 ? "end" : "middle"}>Call Wall {prof.callWall}</text>}
        {inRange(prof.putWall) && <text x={x(prof.putWall!)} y={H - B - 14} fill="var(--down)" fontSize="9" textAnchor="middle">Put Wall {prof.putWall}</text>}
        {inRange(prof.flip) && <text x={x(prof.flip!)} y={T - 14} fill="var(--warn)" fontSize="9" textAnchor="middle">{prof.flip!.toFixed(2)}</text>}
        <text x={x(d.spot)} y={T - 4} fill="var(--text)" fontSize="9" textAnchor="middle">{d.spot.toFixed(2)}</text>
        <text x={L} y={T + 9} fill="var(--muted)" fontSize="8">{short(maxBar)}</text>
        <text x={L} y={H - B - 3} fill="var(--muted)" fontSize="8">{short(maxBar)}</text>
        <text x={W - R} y={T + 9} fill="var(--accent)" fontSize="8" textAnchor="end">{short(maxAgg)}</text>
        <text x={W - R} y={H - B - 3} fill="var(--accent)" fontSize="8" textAnchor="end">-{short(maxAgg)}</text>
        <text x={L} y={H - 6} fill="var(--muted)" fontSize="9">{lo}</text>
        <text x={W / 2} y={H - 6} fill="var(--muted)" fontSize="9" textAnchor="middle">{Math.round((lo + hi) / 2)}  (strike price)</text>
        <text x={W - R} y={H - 6} fill="var(--muted)" fontSize="9" textAnchor="end">{hi}</text>
      </svg>
      <div className="gk-legend"><span className="c">● Call</span><span className="p">● Put</span><span className="a">━ Aggregate GEX</span><span className="f">━ Gamma flip</span><span className="l">┅ Last price</span></div>
      <div className="gk-chart-facts">
        <span>Gamma flip <b>{prof.flip === null ? '—' : prof.flip.toFixed(2)}</b></span>
        <span>Call wall <b>{prof.callWall ?? '—'}</b></span>
        <span>Put wall <b>{prof.putWall ?? '—'}</b></span>
        <span>Max pain <b>{prof.maxPain ?? '—'}</b></span>
        <span>Net <b>{fmtMoney(rows[rows.length - 1].aggregate)}</b></span>
      </div>
    </div>
  );
};
