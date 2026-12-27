import type { OptionChain } from '../services/realMarketData';
import type { ChartData } from '../types';
import { bsGamma, computeGex } from './gex';
import { closeTime } from './marketCalendar';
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
    const expiry = closeTime(c.expirationDate);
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

/**
 * A node price has just gone through on its way to the King. Once price is past a strike it no longer sits "between the price
 * and the King", so without this the break of a node would never be reported. `recent` are the last hour's candles: the node
 * must lie between where price was in that hour and where it is now. Checked only when no node is ahead.
 */
export const detectPassedNode = (strikes: StrikeRow[], spot: number, king: StrikeRow | null, recent: ChartData[], tol = NODE_TOLERANCE): Node | null => {
  if (!king || !(spot > 0) || !recent.length || king.strike === spot) return null;
  const up = king.strike > spot;
  const from = up ? Math.min(...recent.map((b) => b.close)) : Math.max(...recent.map((b) => b.close));
  const floor = Math.abs(king.net) * MIN_NODE_SHARE;
  const found = strikes
    .filter((s) => s.strike !== king.strike && s.net > 0 && s.net >= floor && (up ? s.strike > from && s.strike < spot * (1 - tol) : s.strike < from && s.strike > spot * (1 + tol)))
    .sort((a, b) => b.net - a.net)[0];
  if (!found) return null;
  return { strike: found.strike, gex: found.net, king, towardKing: up ? 'up' : 'down', vsKing: Math.abs(king.net) > 0 ? found.net / Math.abs(king.net) : 0 };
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
 * as passed until price comes back to the approach side. Only finished candles decide: `live` is the candle still forming, which
 * can show that price is at the node but cannot end a test.
 */
export const trackNode = (bars: ChartData[], node: Node, tol = NODE_TOLERANCE, live: ChartData | null = null): Tracking => {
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
  if (live && !open && !passed && reach(live)) {
    tests.push({ start: live.time, end: null, outcome: 'open' });
    states.push('TESTING');
  }
  const state = states.length ? states[states.length - 1] : 'WATCH';
  let since: number | null = null;
  if (states.length) {
    let i = states.length - 1;
    while (i > 0 && states[i - 1] === state) i--;
    since = (bars[i] ?? live)?.time ?? null;
  }
  const lastBar = live ?? bars[bars.length - 1];
  const position: Tracking['position'] = !lastBar ? 'approach' : passed ? 'through' : away(lastBar) ? 'approach' : 'at';
  const held = tests.filter((x) => x.outcome === 'hold').length;
  const broke = tests.filter((x) => x.outcome === 'break').length;
  return { state, since, tests, held, broke, testNumber: Math.max(1, tests.length), position };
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

// ---- plain-English reading -------------------------------------------------------------------------------------------------------

export interface Advice {
  action: 'CALLS' | 'PUTS' | 'WAIT';
  /** How many of the supporting conditions line up (never a probability) */
  strength: 'stronger' | 'weaker' | 'none';
  headline: string;
  why: string[];
  target: number | null;
  stop: string | null;
  /** Reward next to risk, when both distances are known */
  rr: number | null;
  contract: string;
  cautions: string[];
}

interface AdviceInput {
  symbol: string;
  spot: number;
  book: Book | null;
  node: Node | null;
  tracking: Tracking | null;
  moves: ExpectedMove[];
  trinity: TrinityResult | null;
}

const lvl = (n: number) => (n >= 1000 ? n.toFixed(0) : n.toFixed(2));

/**
 * Turns the gamma map into one reading: which side the levels lean, where price is likely to be pushed to, and where the idea
 * is wrong. It describes what the gamma levels imply; it is not a forecast and not a measured edge.
 */
export const gatekeeperAdvice = (a: AdviceInput): Advice => {
  const { spot, book, node, tracking: tr } = a;
  const cautions = [
    'This is a reading of the gamma map, not a prediction: it assumes dealers are long the calls and short the puts, which is a guess about positioning.',
    'The ~66% hold rate quoted for these levels is a rule of thumb that this app has not measured.',
  ];
  const wait = (headline: string, why: string[]): Advice => ({ action: 'WAIT', strength: 'none', headline, why, target: null, stop: null, rr: null, contract: '', cautions });
  if (!book || !(spot > 0)) return wait('No reading yet: the option data has not loaded.', []);

  const positive = book.net >= 0;
  const dayMove = a.moves.find((m) => m.days <= 1.5) ?? a.moves[0];
  const buffer = spot * NODE_TOLERANCE * 2;
  const agree = a.trinity && a.trinity.available >= 2 ? a.trinity.agree : null;

  const build = (action: 'CALLS' | 'PUTS', headline: string, why: string[], target: number | null, stop: string, stopLevel: number | null, base: number, extraCautions: string[] = []): Advice => {
    // count what supports the idea
    let score = base;
    if (agree === true) { score++; why.push('SPX, SPY and QQQ show the same gamma regime.'); }
    if (agree === false) { score--; why.push('SPX, SPY and QQQ do NOT agree on the regime: a weaker picture.'); }
    const dist = target !== null ? Math.abs(target - spot) : null;
    const risk = stopLevel !== null ? Math.abs(spot - stopLevel) + buffer : null;
    const rr = dist !== null && risk ? dist / risk : null;
    let contract = action === 'CALLS' ? 'Calls' : 'Puts';
    if (dist !== null && dayMove) {
      contract += dist > spot * (dayMove.pct / 100)
        ? `: the target is farther than a typical day's move (±${dayMove.pct.toFixed(2)}%), so a 0DTE has to be right and fast; a weekly gives it time.`
        : `: the target is within a typical day's move (±${dayMove.pct.toFixed(2)}%), so a 0DTE or the nearest expiry can reach it. Near-the-money strikes, not far out.`;
    }
    if (rr !== null && rr < 1.2) { score--; why.push(`Reward is only about ${rr.toFixed(1)}× the risk to the stop level: thin.`); }
    return { action, strength: score >= 3 ? 'stronger' : 'weaker', headline, why, target, stop, rr, contract, cautions: [...extraCautions, ...cautions] };
  };

  if (node && tr) {
    const kingUp = node.towardKing === 'up';
    const n = tr.testNumber;
    const away = kingUp // where price goes when the node rejects it
      ? [book.putWall, book.zeroGamma].filter((x): x is number => x !== null && x < spot - buffer).sort((x, y) => y - x)[0] ?? null
      : [book.callWall, book.zeroGamma].filter((x): x is number => x !== null && x > spot + buffer).sort((x, y) => x - y)[0] ?? null;
    const sizeNote = `The node (${node.strike}) is ${Math.round(node.vsKing * 100)}% the size of the King (${node.king.strike}).`;

    if (tr.state === 'BREAK') {
      const act = kingUp ? 'CALLS' : 'PUTS';
      return build(act, `Price closed through the ${node.strike} node, which opens the way to the King at ${node.king.strike}: lean ${act}.`, [
        `A candle closed beyond ${node.strike} toward the King, so the speed bump has flipped.`,
        sizeNote,
        positive ? 'Positive gamma overall, so the follow-through can be slower and choppier.' : 'Negative gamma overall: a move through a level can run.',
      ], node.king.strike, `a candle closing back ${kingUp ? 'below' : 'above'} ${node.strike}`, node.strike, positive ? 2 : 3);
    }
    if (tr.state === 'REJECT') {
      if (n >= 3) return wait(`The ${node.strike} node has been tested ${n} times today: stand aside.`, [`Rule of thumb: by the 3rd test the level tends to give way, so fading it is a poor bet, and chasing the break is early. ${sizeNote}`]);
      const act = kingUp ? 'PUTS' : 'CALLS';
      return build(act, `Price is being rejected at the ${node.strike} node: lean ${act} back toward ${away !== null ? lvl(away) : 'where it came from'}.`, [
        `Candles are closing back on the ${kingUp ? 'lower' : 'upper'} side of ${node.strike} (test #${n} today, held ${tr.held}, broke ${tr.broke}).`,
        sizeNote,
        positive ? 'Positive gamma overall: dealer hedging leans against moves, which suits a fade.' : 'Negative gamma overall: a fade is riskier because moves can run.',
      ], away, `a candle closing ${kingUp ? 'above' : 'below'} ${node.strike}`, node.strike, (positive ? 3 : 1) + (n === 1 ? 1 : 0) + (node.vsKing >= 0.5 ? 1 : 0), positive ? [] : ['The regime is negative gamma, where fading levels works less well.']);
    }
    if (tr.state === 'TESTING') {
      return wait(`Price is testing the ${node.strike} node right now: wait for a candle close.`, [
        `A close back ${kingUp ? 'below' : 'above'} ${node.strike} turns this into a ${kingUp ? 'PUTS' : 'CALLS'} idea (rejection). A close ${kingUp ? 'above' : 'below'} it turns it into a ${kingUp ? 'CALLS' : 'PUTS'} idea (break, target ${node.king.strike}).`,
        sizeNote,
      ]);
    }
    // WATCH
    return wait(`Price has not reached the ${node.strike} node yet: nothing to do now.`, [
      `Plan: if price reaches ${node.strike} and candles close back ${kingUp ? 'below' : 'above'} it, that is a ${kingUp ? 'PUTS' : 'CALLS'} setup; if one closes ${kingUp ? 'above' : 'below'} it, a ${kingUp ? 'CALLS' : 'PUTS'} setup toward ${node.king.strike}.`,
      sizeNote,
    ]);
  }

  // no node: the walls still give a range when gamma is positive
  const pw = book.putWall, cw = book.callWall;
  if (positive && pw !== null && cw !== null && cw > pw) {
    const pos = (spot - pw) / (cw - pw);
    if (pos <= 0.15) return build('CALLS', `No gatekeeper, but price sits at the put wall (${lvl(pw)}) in positive gamma: a weak lean ${'CALLS'} toward ${lvl((pw + cw) / 2)}.`, [`Price is ${Math.round(pos * 100)}% of the way from the put wall to the call wall; positive gamma tends to hold a range.`], (pw + cw) / 2, `a candle closing below ${lvl(pw)}`, pw, 0);
    if (pos >= 0.85) return build('PUTS', `No gatekeeper, but price sits at the call wall (${lvl(cw)}) in positive gamma: a weak lean PUTS toward ${lvl((pw + cw) / 2)}.`, [`Price is ${Math.round(pos * 100)}% of the way from the put wall to the call wall; positive gamma tends to hold a range.`], (pw + cw) / 2, `a candle closing above ${lvl(cw)}`, cw, 0);
    return wait('No gatekeeper and price is mid-range: no edge from this card.', [`Positive gamma with price between the put wall (${lvl(pw)}) and the call wall (${lvl(cw)}): expect chop. The edges of that range are the places to look.`]);
  }
  return wait(positive ? 'No gatekeeper right now: no edge from this card.' : 'No gatekeeper and negative gamma: moves can run, and there is no level to lean on.', [positive ? 'No strike with large positive gamma sits between the price and the King.' : 'Negative gamma amplifies moves in both directions; take direction from your own trigger and size smaller.']);
};
