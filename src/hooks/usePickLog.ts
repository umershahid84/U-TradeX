import { useEffect, useRef } from 'react';
import { RealMarketDataService } from '../services/realMarketData';
import { rankZeroDte } from '../utils/optionScoring';
import { etClock } from '../utils/lateDay';
import { loadPicks, savePicks } from '../utils/pickLog';

// Times (New York) at which the current top picks are written down, and how long after a time it can still be taken
const SLOTS = ['09:45', '10:30', '11:30', '12:30', '13:30', '14:30', '15:15'];
const GRACE_MIN = 25;
const TOP = 3;
const toMin = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3);
const mid = (c: { bid: number; ask: number; lastPrice: number }) => (c.bid > 0 && c.ask >= c.bid ? (c.bid + c.ask) / 2 : c.lastPrice);

/**
 * While the app is open during the session, writes down the best 0DTE calls and puts of each symbol at set times and keeps
 * updating what those contracts are worth, so their outcome can be reviewed (Options tab, "Pick log").
 * It only records while the app is open: a closed browser records nothing.
 */
export const usePickLog = (symbols: string[], enabled: boolean, onChange?: () => void) => {
  const busy = useRef(false);
  const cb = useRef(onChange);
  cb.current = onChange;
  const key = symbols.join(',');

  useEffect(() => {
    if (!enabled) return;
    const market = RealMarketDataService.getInstance();
    const tick = async () => {
      if (busy.current) return;
      const now = Date.now();
      const c = etClock(now);
      if (c.weekday === 0 || c.weekday === 6 || c.minutes < 9 * 60 + 40 || c.minutes > 16 * 60 + 2) return;
      busy.current = true;
      try {
        let list = loadPicks();
        let changed = false;
        for (const symbol of symbols) {
          const open = list.filter((p) => p.symbol === symbol && p.date === c.date && !p.closed);
          const slot = SLOTS.filter((s) => c.minutes >= toMin(s) && c.minutes <= toMin(s) + GRACE_MIN && !list.some((p) => p.symbol === symbol && p.date === c.date && p.slot === s)).pop();
          if (!open.length && !slot) continue;
          const chains = await market.fetchOptionsChain(symbol, c.date).catch(() => []);
          const ch = chains[0];
          if (!ch) continue;
          // pending picks: update what they are worth now
          for (const p of open) {
            const contract = (p.side === 'call' ? ch.calls : ch.puts).find((x) => Math.abs(x.strike - p.strike) < 0.0005);
            if (!contract) continue;
            const m = mid(contract);
            if (!(m >= 0)) continue;
            p.last = m;
            p.lastAt = now;
            p.high = Math.max(p.high, m);
            if (c.minutes >= 15 * 60 + 50) p.closed = true;
            changed = true;
          }
          // a new slot: write down the current top picks
          if (slot) {
            const spot = await market.getCurrentPrice(symbol, false).catch(() => 0);
            if (spot > 0) {
              const slotAt = `${slot}`;
              (['call', 'put'] as const).forEach((side) => {
                rankZeroDte(side, { expiry: c.date, calls: ch.calls, puts: ch.puts }, spot, TOP, now).forEach((r, i) => {
                  list.push({
                    id: `${c.date}|${symbol}|${slotAt}|${side}|${r.contract.strike}`, date: c.date, slot: slotAt, symbol, side,
                    strike: r.contract.strike, expiry: c.date, rank: i + 1, grade: r.grade, score: Math.round(r.score), spot,
                    entry: r.mid, last: r.mid, lastAt: now, high: r.mid, closed: false,
                  });
                });
              });
              changed = true;
            }
          }
        }
        if (changed) {
          list = [...new Map(list.map((p) => [p.id, p])).values()];
          savePicks(list);
          cb.current?.();
        }
      } finally {
        busy.current = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
};
