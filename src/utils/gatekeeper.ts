import type { OptionChain } from '../services/realMarketData';
import type { ChartData } from '../types';
import { bsGamma, computeGex } from './gex';
import { daysToExpiry } from './optionScoring';

// The "Gatekeeper": a strike with large positive dealer gamma that sits between the price and the King (the strike with
// the most gamma, the magnet). Price has to get through that strike to reach the King, so it is where price tends to be
// pushed back (a "mean revert" setup) until the strike breaks.
//
// Everything here is estimated from public open interest and implied volatility with the same convention other GEX tools
// use (dealers long the calls and short the puts customers hold). It is rechecked on each refresh. It is not a forecast.

const SQRT_2PI = Math.sqrt(2 * Math.PI);
const YEAR_MS = 365 * 24 * 3600 * 1000;

export interface StrikeRow {
  strike: number;
  call: number;
  put: number;
  /** Call plus put gamma exposure in dollars per 1% move (positive = dealers dampen moves there) */
  net: number;
  /** Vanna exposure in dollars of delta per 1 volatility point */
  vex: number;
}

export interface Book {
  spot: number;
  expirations: string[];
  strikes: StrikeRow[];
  /** Total gamma exposure and total vanna exposure of these expiries */
  net: number;
  vex: number;
  /** The strike with the most gamma (largest absolute net), within 10% of the price */
  king: StrikeRow | null;
  callWall: number | null;
  putWall: number | null;
  /** Price where the total gamma flips sign, nearest to the price */
  zeroGamma: number | null;
  /** The brokerage's own Greeks, or a Black-Scholes estimate */
  gammaSource: 'moomoo' | 'estimated';
}

/** Black-Scholes vanna per share (zero rate): how delta moves when implied volatility moves */
const bsVanna = (spot: number, strike: number, iv: number, years: number): number => {
  if (!(spot > 0 && strike > 0 && iv > 0 && years > 0)) return 0;
  const sd = iv * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + 0.5 * sd * sd) / sd;
  const d2 = d1 - sd;
  return (-Math.exp(-0.5 * d1 * d1) / SQRT_2PI) * (d2 / iv);
};

/** Gamma and vanna exposure per strike for a set of expiries, with the King, walls and the zero-gamma price */
export const buildBook = (chains: OptionChain[], spot: number, now = Date.now()): Book | null => {
  if (!(spot > 0) || !chains.length) return null;
  const g = computeGex(chains, spot, now);
  if (!g) return null;
  // vanna per strike, with the same inputs and signs as the gamma figures
  const vex = new Map<number, number>();
  for (const c of chains) {
    const expiry = Date.parse(`${c.expirationDate}T20:30:00Z`);
    const years = Math.max(expiry - now, 2 * 3600 * 1000) / YEAR_MS;
    for (const [list, sign] of [[c.calls, 1], [c.puts, -1]] as const) {
      for (const k of list) {
        if (!(k.openInterest > 0 && k.impliedVolatility > 0.01)) continue;
        const v = sign * bsVanna(spot, k.strike, k.impliedVolatility, years) * k.openInterest * 100 * spot * 0.01;
        vex.set(k.strike, (vex.get(k.strike) ?? 0) + v);
      }
    }
  }
  const strikes: StrikeRow[] = g.strikes.map((s) => ({ strike: s.strike, call: s.call, put: s.put, net: s.call + s.put, vex: vex.get(s.strike) ?? 0 }));
  const near = strikes.filter((s) => Math.abs(s.strike / spot - 1) <= 0.1);
  const king = near.reduce<StrikeRow | null>((b, s) => (!b || Math.abs(s.net) > Math.abs(b.net) ? s : b), null);
  return {
    spot,
    expirations: chains.map((c) => c.expirationDate),
    strikes,
    net: g.net,
    vex: strikes.reduce((a, s) => a + s.vex, 0),
    king,
    callWall: g.callWall,
    putWall: g.putWall,
    zeroGamma: g.flip,
    gammaSource: g.gammaSource,
  };
};

export interface Node {
  strike: number;
  /** Its gamma exposure in dollars per 1% move */
  gex: number;
  king: StrikeRow;
  /** Which way the King lies from the node */
  towardKing: 'up' | 'down';
  /** How big the node is next to the King (0-1+) */
  vsKing: number;
}

/** How close (as a fraction of the strike) counts as "at the node" */
export const NODE_TOLERANCE = 0.0012;
/** A node must carry at least this share of the King's gamma to count as large */
export const MIN_NODE_SHARE = 0.25;

/**
 * The gatekeeper: among the strikes between the price and the King (the price itself counts when it is at the strike),
 * the one with the largest positive gamma, if it is at least a quarter of the King's. Null when there is none.
 */
export const detectNode = (strikes: StrikeRow[], spot: number, king: StrikeRow | null, tol = NODE_TOLERANCE): Node | null => {
  if (!king || !(spot > 0) || king.strike === 0) return null;
  const pad = spot * tol;
  const lo = Math.min(spot, king.strike) - pad;
  const hi = Math.max(spot, king.strike) + pad;
  const floor = Math.abs(king.net) * MIN_NODE_SHARE;
  const found = strikes
    .filter((s) => s.strike !== king.strike && s.strike >= lo && s.strike <= hi && s.net > 0 && s.net >= floor)
    .sort((a, b) => b.net - a.net || Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0];
  if (!found) return null;
  return { strike: found.strike, gex: found.net, king, towardKing: king.strike > found.strike ? 'up' : 'down', vsKing: Math.abs(king.net) > 0 ? found.net / Math.abs(king.net) : 0 };
};

export type GateState = 'WATCH' | 'TESTING' | 'REJECT' | 'BREAK';
export interface NodeTest {
  /** Time of the first candle that reached the node and of the one that ended the test (null while it is still going) */
  start: number;
  end: number | null;
  outcome: 'hold' | 'break' | 'open';
}

export interface Tracking {
  state: GateState;
  /** Candle time the current state began */
  since: number | null;
  tests: NodeTest[];
  held: number;
  broke: number;
  /** 1 for the first test, 2 for the second...: finished tests plus the one under way */
  testNumber: number;
  /** Where price is now: on the approach side of the node, at it, or through it */
  position: 'approach' | 'at' | 'through';
}

/**
 * Walks today's candles against the node and counts the tests. A test starts when a candle reaches the node (comes within
 * the tolerance); it ends as a HOLD when a candle closes back on the approach side by more than twice the tolerance, and as a
 * BREAK when a candle closes beyond the node, toward the King, by more than the tolerance. After a break the node counts
 * as passed until price comes back to the approach side.
 */
export const trackNode = (bars: ChartData[], node: Node, tol = NODE_TOLERANCE): Tracking => {
  const t = node.strike * tol;
  const up = node.towardKing === 'up';
  const reach = (b: ChartData) => (up ? b.high >= node.strike - t : b.low <= node.strike + t);
  const through = (b: ChartData) => (up ? b.close > node.strike + t : b.close < node.strike - t);
  // leaving the node takes twice the tolerance, so a candle hovering at the edge does not end a test and start the next
  const away = (b: ChartData) => (up ? b.close < node.strike - 2 * t : b.close > node.strike + 2 * t);

  const tests: NodeTest[] = [];
  const states: GateState[] = [];
  let open: NodeTest | null = null;
  let passed = false;
  let last: GateState = 'WATCH';
  for (const b of bars) {
    if (passed) {
      // through the node: wait for price to come back to the approach side before counting tests again
      if (!away(b)) {
        states.push('BREAK');
        continue;
      }
      passed = false;
      last = 'WATCH';
    }
    if (!open && reach(b)) {
      open = { start: b.time, end: null, outcome: 'open' };
      tests.push(open);
    }
    if (open) {
      if (through(b)) {
        open.end = b.time;
        open.outcome = 'break';
        open = null;
        passed = true;
        last = 'BREAK';
        states.push('BREAK');
      } else if (away(b)) {
        open.end = b.time;
        open.outcome = 'hold';
        open = null;
        last = 'REJECT';
        states.push('REJECT');
      } else {
        // at the node: rejecting while candles close back on the approach side of the strike, testing otherwise
        const back = up ? b.close <= node.strike : b.close >= node.strike;
        last = back ? 'REJECT' : 'TESTING';
        states.push(last);
      }
    } else {
      states.push(last);
    }
  }
  const state = states.length ? states[states.length - 1] : 'WATCH';
  let since: number | null = null;
  if (bars.length) {
    let i = states.length - 1;
    while (i > 0 && states[i - 1] === state) i--;
    since = bars[i].time;
  }
  const lastBar = bars[bars.length - 1];
  const position: Tracking['position'] = !lastBar ? 'approach' : passed ? 'through' : away(lastBar) ? 'approach' : 'at';
  const held = tests.filter((x) => x.outcome === 'hold').length;
  const broke = tests.filter((x) => x.outcome === 'break').length;
  return { state: bars.length ? state : 'WATCH', since, tests, held, broke, testNumber: Math.max(1, tests.length), position };
};

export interface ProfileRow {
  strike: number;
  /** Positive call gamma and negative put gamma, in dollars per 1% move */
  call: number;
  put: number;
  net: number;
  /** Running total of net gamma from the lowest strike shown up to this one (the "aggregate GEX" line) */
  aggregate: number;
}

export interface GexProfile {
  rows: ProfileRow[];
  /** The strikes with the biggest call and the biggest put gamma */
  callWall: number | null;
  putWall: number | null;
  /** Where the aggregate line crosses zero, nearest to the price (the "gamma flip" of a strike chart) */
  flip: number | null;
  /** The strike where option holders would lose the least at expiry (all strikes of the chosen expiries) */
  maxPain: number | null;
}

/**
 * Gamma by strike for one or more expiries, laid out like a strike chart: call and put bars, their running total, the walls,
 * the gamma flip and max pain. `rangePct` limits the strikes shown to that share of the price each way.
 */
export const gexProfile = (chains: OptionChain[], spot: number, rangePct: number, now = Date.now()): GexProfile | null => {
  const book = buildBook(chains, spot, now);
  if (!book) return null;
  const shown = book.strikes.filter((s) => Math.abs(s.strike / spot - 1) <= rangePct).sort((a, b) => a.strike - b.strike);
  let run = 0;
  const rows: ProfileRow[] = shown.map((s) => ({ strike: s.strike, call: s.call, put: s.put, net: s.net, aggregate: (run += s.net) }));
  if (!rows.length) return null;
  const callWall = rows.reduce<ProfileRow | null>((b, r) => (r.call > 0 && (!b || r.call > b.call) ? r : b), null);
  const putWall = rows.reduce<ProfileRow | null>((b, r) => (r.put < 0 && (!b || r.put < b.put) ? r : b), null);
  let flip: number | null = null;
  let best = Infinity;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if ((a.aggregate < 0 && b.aggregate >= 0) || (a.aggregate > 0 && b.aggregate <= 0)) {
      const x = a.strike + ((b.strike - a.strike) * (0 - a.aggregate)) / (b.aggregate - a.aggregate);
      if (Math.abs(x - spot) < best) {
        best = Math.abs(x - spot);
        flip = x;
      }
    }
  }
  // max pain: total value option holders would receive at each possible settlement strike
  const oi = new Map<number, { c: number; p: number }>();
  for (const ch of chains) {
    for (const k of ch.calls) oi.set(k.strike, { c: (oi.get(k.strike)?.c ?? 0) + (k.openInterest || 0), p: oi.get(k.strike)?.p ?? 0 });
    for (const k of ch.puts) oi.set(k.strike, { c: oi.get(k.strike)?.c ?? 0, p: (oi.get(k.strike)?.p ?? 0) + (k.openInterest || 0) });
  }
  const strikes = [...oi.keys()].sort((a, b) => a - b);
  let maxPain: number | null = null;
  let low = Infinity;
  for (const s of strikes) {
    let pain = 0;
    for (const [k, v] of oi) pain += v.c * Math.max(0, s - k) + v.p * Math.max(0, k - s);
    if (pain < low) {
      low = pain;
      maxPain = s;
    }
  }
  return { rows, callWall: callWall?.strike ?? null, putWall: putWall?.strike ?? null, flip, maxPain };
};

export interface ExpectedMove {
  label: string;
  days: number;
  /** At-the-money implied volatility of the expiry used, and which expiry */
  iv: number;
  expiry: string;
  low: number;
  high: number;
  /** One standard deviation as a percent of the price */
  pct: number;
}

const atmIv = (c: OptionChain, spot: number): number | null => {
  const pick = (list: OptionChain['calls']) =>
    list.filter((k) => k.impliedVolatility > 0.01 && k.impliedVolatility < 5).sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0];
  const a = pick(c.calls), b = pick(c.puts);
  const v = [a, b].filter(Boolean).map((k) => k!.impliedVolatility);
  return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null;
};

/** One-standard-deviation ranges for a day, a week, a month and a year, from at-the-money IV of the nearest matching expiry */
export const expectedMoves = (chains: OptionChain[], spot: number, now = Date.now()): ExpectedMove[] => {
  const out: ExpectedMove[] = [];
  const have = chains.map((c) => ({ c, dte: daysToExpiry(c.expirationDate, now) })).filter((x) => x.dte >= 0.5);
  for (const [label, days] of [['Daily', 1], ['Weekly', 7], ['Monthly', 30], ['Annual', 365]] as const) {
    const best = [...have].sort((a, b) => Math.abs(a.dte - days) - Math.abs(b.dte - days))[0];
    // the expiry must be reasonably near the horizon asked for, or the figure is not shown
    if (!best || Math.abs(best.dte - days) > Math.max(days * 0.6, 2)) continue;
    const iv = atmIv(best.c, spot);
    if (!iv) continue;
    const sd = spot * iv * Math.sqrt(days / 365);
    out.push({ label, days, iv, expiry: best.c.expirationDate, low: spot - sd, high: spot + sd, pct: (sd / spot) * 100 });
  }
  return out;
};

export interface Member {
  symbol: string;
  /** null when this instrument's options are not available */
  regime: 'positive' | 'negative' | null;
  net: number | null;
  spot: number | null;
  zeroGamma: number | null;
}

export interface TrinityResult {
  agree: boolean;
  available: number;
  total: number;
  text: string;
}

/** Do SPX, SPY and QQQ show the same gamma regime? Instruments without option data are left out and said so. */
export const trinity = (members: Member[]): TrinityResult => {
  const have = members.filter((m) => m.regime);
  const missing = members.filter((m) => !m.regime).map((m) => m.symbol);
  if (have.length < 2) return { agree: false, available: have.length, total: members.length, text: 'Not enough instruments with option data to compare' };
  const first = have[0].regime;
  const agree = have.every((m) => m.regime === first);
  const names = have.map((m) => m.symbol).join(', ');
  const text = agree
    ? `Agree: ${first} gamma on ${names}${missing.length ? ` (${missing.join(', ')} unavailable)` : ''}`
    : `Split: ${have.map((m) => `${m.symbol} ${m.regime}`).join(', ')}${missing.length ? ` (${missing.join(', ')} unavailable)` : ''}`;
  return { agree, available: have.length, total: members.length, text };
};

export const fmtMoney = (n: number): string => {
  const a = Math.abs(n);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : `${Math.round(a / 1e3)}K`;
  return `${n < 0 ? '-' : '+'}$${s}`;
};

/** "11:39 AM PT" for a candle time in milliseconds */
export const fmtPacific = (ms: number): string =>
  `${new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' })} PT`;

export { bsGamma };
