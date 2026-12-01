import React, { useMemo, useState } from 'react';
import { PickEntry, pickPct, pickStats, savePicks } from '../utils/pickLog';

const f = (n: number, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '–');
const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The 0DTE picks the app wrote down, with what each was worth afterwards */
export const PickLogView: React.FC<{ picks: PickEntry[]; onCleared: () => void }> = ({ picks, onCleared }) => {
  const [side, setSide] = useState<'all' | 'call' | 'put'>('all');
  const [slot, setSlot] = useState('all');
  const [top, setTop] = useState(false);
  const list = useMemo(
    () => picks.filter((p) => (side === 'all' || p.side === side) && (slot === 'all' || p.slot === slot) && (!top || p.rank === 1)),
    [picks, side, slot, top]
  );
  const st = pickStats(list);
  const slots = [...new Set(picks.map((p) => p.slot))].sort();
  const days = [...new Set(list.map((p) => p.date))].sort().reverse();
  const perDay = days.map((d) => ({ d, s: pickStats(list.filter((p) => p.date === d)) }));

  return (
    <div className="best-list pick-log">
      <div className="best-note">
        The best 0DTE calls and puts of SPY and QQQ, written down at set times (9:45, 10:30, 11:30, 12:30, 1:30, 2:30, 3:15 ET) while this app is open,
        and what each was worth later the same day (bid/ask midpoint, before commissions). Nothing is recorded while the app is closed, and a pick
        counts as "closed" only if a 3:50 pm quote was seen. A small sample says little: judge it over weeks.
      </div>
      {!picks.length ? (
        <div className="no-data">Nothing recorded yet. Picks are written down during market hours (the first at 9:45 ET).</div>
      ) : (
        <>
          <div className="pl-filters">
            <select value={side} onChange={(e) => setSide(e.target.value as typeof side)}><option value="all">Calls + puts</option><option value="call">Calls</option><option value="put">Puts</option></select>
            <select value={slot} onChange={(e) => setSlot(e.target.value)}><option value="all">Every time</option>{slots.map((s) => <option key={s} value={s}>{s} ET</option>)}</select>
            <label><input type="checkbox" checked={top} onChange={(e) => setTop(e.target.checked)} /> #1 pick only</label>
          </div>
          <div className="pl-stats">
            <div><b>{st.n}</b><span>picks</span></div>
            <div><b>{f(st.winPct, 0)}%</b><span>ended in profit</span></div>
            <div className={st.avgPct >= 0 ? 'up' : 'down'}><b>{f(st.avgPct)}%</b><span>average</span></div>
            <div className={st.medianPct >= 0 ? 'up' : 'down'}><b>{f(st.medianPct)}%</b><span>median</span></div>
            <div><b>{f(st.bestExitAvgPct)}%</b><span>avg best exit (hindsight)</span></div>
          </div>
          <table className="pl-tbl"><tbody>
            <tr><th>Day</th><th>Picks</th><th>Profit</th><th>Avg %</th></tr>
            {perDay.map(({ d, s }) => <tr key={d}><td>{dayName(d)}</td><td>{s.n}</td><td>{f(s.winPct, 0)}%</td><td className={s.avgPct >= 0 ? 'up' : 'down'}>{f(s.avgPct)}</td></tr>)}
          </tbody></table>
          <details>
            <summary>All picks ({list.length})</summary>
            <table className="pl-tbl"><tbody>
              <tr><th>Day</th><th>Time</th><th>Pick</th><th>In</th><th>Last</th><th>%</th></tr>
              {[...list].sort((a, b) => (a.date + a.slot < b.date + b.slot ? 1 : -1)).slice(0, 200).map((p) => (
                <tr key={p.id}>
                  <td>{dayName(p.date)}</td><td>{p.slot}</td>
                  <td>{p.symbol} {p.strike}{p.side === 'call' ? 'C' : 'P'} #{p.rank}</td>
                  <td>{f(p.entry, 2)}</td><td>{f(p.last, 2)}{p.closed ? '' : '*'}</td>
                  <td className={pickPct(p) >= 0 ? 'up' : 'down'}>{f(pickPct(p))}</td>
                </tr>
              ))}
            </tbody></table>
            <div className="best-note">* last value seen, not the close</div>
          </details>
          <button type="button" className="pl-clear" onClick={() => { if (window.confirm('Delete the whole pick log?')) { savePicks([]); onCleared(); } }}>Clear log</button>
        </>
      )}
    </div>
  );
};
