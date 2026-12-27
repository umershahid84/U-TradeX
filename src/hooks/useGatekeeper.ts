import { useCallback, useEffect, useRef, useState } from 'react';
import { OptionChain, RealMarketDataService } from '../services/realMarketData';
import type { ChartData } from '../types';
import { etClock } from '../utils/lateDay';
import { daysToExpiry } from '../utils/optionScoring';
import { Book, ExpectedMove, Member, Node, Tracking, TrinityResult, buildBook, detectNode, detectPassedNode, expectedMoves, trackNode, trinity } from '../utils/gatekeeper';

/** Any ticker with listed options; SPX, SPY and QQQ also get the Trinity comparison */
export type GkSymbol = string;

export interface GatekeeperData {
  symbol: GkSymbol;
  spot: number;
  /** All expiries fetched (the nearest few), and today's (or the next session's) expiry on its own */
  book: Book | null;
  zero: Book | null;
  zeroExpiry: string;
  zeroIsToday: boolean;
  node: Node | null;
  tracking: Tracking | null;
  moves: ExpectedMove[];
  trinity: TrinityResult | null;
  members: Member[];
  /** The option chains behind the numbers, by expiry (for the strike chart) */
  chains: Record<string, OptionChain>;
  source: 'moomoo' | 'yahoo' | 'schwab' | '';
  updatedAt: number;
}

const CHAIN_EVERY_MS = 5 * 60_000; // open interest changes once a day: the chains are re-read every five minutes
const LIVE_EVERY_MS = 30_000; // candles and the price: every 30 seconds, then everything is recomputed
const NEAR_EXPIRIES = 4;
const TRINITY: { symbol: string; fetch: string }[] = [
  { symbol: 'SPX', fetch: '^SPX' },
  { symbol: 'SPY', fetch: 'SPY' },
  { symbol: 'QQQ', fetch: 'QQQ' },
];

const pickExpiries = (dates: string[], now: number) => {
  const today = etClock(now).date;
  const zero = dates.find((d) => d >= today) ?? '';
  const near = dates.filter((d) => d >= today).slice(0, NEAR_EXPIRIES);
  // the horizons of the expected-move table: about a week, a month and a year out
  const horizon = (days: number) => [...dates].filter((d) => daysToExpiry(d, now) >= 0.5).sort((a, b) => Math.abs(daysToExpiry(a, now) - days) - Math.abs(daysToExpiry(b, now) - days))[0];
  const extra = [horizon(1), horizon(7), horizon(30), horizon(365)].filter(Boolean) as string[];
  return { zero, near, all: [...new Set([zero, ...near, ...extra].filter(Boolean))] };
};

/** Gatekeeper data for SPY or QQQ: option chains every five minutes, candles and the price every 30 seconds, recomputed on each. */
const inTrinity = (s: string) => TRINITY.some((m) => m.symbol === s);

export function useGatekeeper(symbol: GkSymbol) {
  const [data, setData] = useState<GatekeeperData | null>(null);
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const chains = useRef<Record<string, OptionChain>>({});
  const plan = useRef<{ zero: string; near: string[]; all: string[] }>({ zero: '', near: [], all: [] });
  const members = useRef<Record<string, Member>>({});
  const bars = useRef<ChartData[]>([]);
  const lastChainAt = useRef(0);
  const busy = useRef(false);
  const [tick, setTick] = useState(0);

  const compute = useCallback(() => {
    const spot = bars.current.length ? bars.current[bars.current.length - 1].close : 0;
    if (!(spot > 0)) return;
    const now = Date.now();
    const have = plan.current.near.map((d) => chains.current[d]).filter(Boolean);
    const all = Object.values(chains.current);
    const book = buildBook(have, spot, now);
    const zc = chains.current[plan.current.zero];
    const zero = zc ? buildBook([zc], spot, now) : null;
    // the newest session's regular-hours candles against the node
    const lastDay = etClock(bars.current[bars.current.length - 1].time).date;
    const todays = bars.current.filter((b) => etClock(b.time).date === lastDay);
    const today = etClock(now).date;
    // only finished candles can end a test; the one still forming just shows that price is at the node
    const barMs = 300_000;
    const lastBar = todays[todays.length - 1];
    const live = lastBar && lastBar.time + barMs > now ? lastBar : null;
    const done = live ? todays.slice(0, -1) : todays;
    let node = book ? detectNode(book.strikes, spot, book.king) : null;
    let tracking = node ? trackNode(done, node, undefined, live) : null;
    if (book && !node) {
      // nothing ahead: was a node broken on the way here in the last hour?
      const passed = detectPassedNode(book.strikes, spot, book.king, done.slice(-13));
      const t = passed ? trackNode(done, passed, undefined, live) : null;
      if (passed && t?.state === 'BREAK') { node = passed; tracking = t; }
    }
    const moves = expectedMoves(all, spot, now);
    const own: Member = { symbol, regime: book ? (book.net >= 0 ? 'positive' : 'negative') : null, net: book?.net ?? null, spot, zeroGamma: book?.zeroGamma ?? null };
    const list: Member[] = !inTrinity(symbol) ? [] : TRINITY.map((m) => (m.symbol === symbol ? own : members.current[m.symbol] ?? { symbol: m.symbol, regime: null, net: null, spot: null, zeroGamma: null }));
    setData({
      symbol, spot, book, zero,
      zeroExpiry: plan.current.zero,
      zeroIsToday: plan.current.zero === today,
      node, tracking, moves, members: list, trinity: list.length ? trinity(list) : null, chains: { ...chains.current },
      source: RealMarketDataService.getInstance().lastOptionsSource,
      updatedAt: now,
    });
  }, [symbol]);

  const run = useCallback(async (full: boolean) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const svc = RealMarketDataService.getInstance();
      const now = Date.now();
      // candles and price: every pass
      bars.current = await svc.fetchChartData(symbol, '5m', '1d', false, false, true);
      if (full || now - lastChainAt.current > CHAIN_EVERY_MS || !Object.keys(chains.current).length) {
        const dates = await svc.getOptionExpirations(symbol, true);
        plan.current = pickExpiries(dates, now);
        const next: Record<string, OptionChain> = {};
        const queue = [...plan.current.all];
        const worker = async () => {
          while (queue.length) {
            const d = queue.shift()!;
            const r = await svc.fetchOptionsChain(symbol, d, true).catch(() => []);
            if (r[0]) next[d] = r[0];
          }
        };
        await Promise.all([worker(), worker()]);
        if (!Object.keys(next).length) throw new Error('The option chains did not load');
        chains.current = next;
        lastChainAt.current = Date.now();
        // the other two of SPX / SPY / QQQ: only their nearest two expiries, for the agreement check
        for (const m of inTrinity(symbol) ? TRINITY : []) {
          if (m.symbol === symbol) continue;
          try {
            const ds = await svc.getOptionExpirations(m.fetch, true);
            const two = pickExpiries(ds, now).near.slice(0, 2);
            const cs = (await Promise.all(two.map((d) => svc.fetchOptionsChain(m.fetch, d, true).catch(() => [])))).map((r) => r[0]).filter(Boolean);
            // the index may have no candles from OpenD: the level the option chain implies is used then
            const px = await svc.fetchChartData(m.symbol === 'SPX' ? '^GSPC' : m.fetch, '5m', '1d', false, false, true).catch(() => []);
            const sp = px.length ? px[px.length - 1].close : cs[0]?.spot ?? 0;
            if (!(sp > 0)) throw new Error('no level');
            const b = buildBook(cs, sp, now);
            members.current[m.symbol] = { symbol: m.symbol, regime: b ? (b.net >= 0 ? 'positive' : 'negative') : null, net: b?.net ?? null, spot: sp, zeroGamma: b?.zeroGamma ?? null };
          } catch {
            members.current[m.symbol] = { symbol: m.symbol, regime: null, net: null, spot: null, zeroGamma: null };
          }
        }
      }
      compute();
      setStatus('ok');
      setError('');
    } catch (e) {
      setStatus('error');
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
    }
  }, [symbol, compute]);

  // a new symbol starts clean
  useEffect(() => {
    chains.current = {};
    bars.current = [];
    members.current = {};
    lastChainAt.current = 0;
    setData(null);
    setStatus('loading');
    void run(true);
    const id = setInterval(() => void run(false), LIVE_EVERY_MS);
    return () => clearInterval(id);
  }, [symbol, run, tick]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { data, status, error, refresh };
}
