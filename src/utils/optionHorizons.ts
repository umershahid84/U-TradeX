import { OptionChainData } from '../services/realMarketData';
import { OptionSide, daysToExpiry, gradeFor, optionDelta, type OptionGrade } from './optionScoring';

/**
 * Picking a contract for a holding period. Each horizon has its own days-to-expiry window, the delta that suits it and how
 * much time decay it can bear. The score ranks how cheaply a contract gives you that exposure; it says nothing about
 * whether the stock will move your way.
 */
export type HorizonId = 'weekly' | 'swing' | 'monthly' | 'long' | 'leap';

export interface Horizon {
  id: HorizonId;
  label: string;
  /** Days to expiry window */
  minDte: number;
  maxDte: number;
  /** Delta the horizon aims for and how far from it a contract still scores */
  delta: number;
  band: number;
  /** Time value lost per day, as a fraction of the price, at which the decay part of the score reaches zero */
  maxDecay: number;
  /** Deep in the money contracts are allowed (stock replacement) */
  allowItm: boolean;
  weights: { liquidity: number; delta: number; breakeven: number; decay: number };
  note: string;
}

export const HORIZONS: Horizon[] = [
  { id: 'weekly', label: 'Weekly', minDte: 3, maxDte: 10, delta: 0.4, band: 0.25, maxDecay: 0.12, allowItm: false, weights: { liquidity: 0.35, delta: 0.25, breakeven: 0.25, decay: 0.15 }, note: '3–10 days. Time works against you fast: the stock has to move soon.' },
  { id: 'swing', label: 'Swing', minDte: 10, maxDte: 30, delta: 0.45, band: 0.25, maxDecay: 0.05, allowItm: false, weights: { liquidity: 0.3, delta: 0.25, breakeven: 0.2, decay: 0.25 }, note: '10–30 days. Room for a multi-day move without paying much for time.' },
  { id: 'monthly', label: 'Monthly', minDte: 30, maxDte: 60, delta: 0.5, band: 0.25, maxDecay: 0.03, allowItm: true, weights: { liquidity: 0.3, delta: 0.25, breakeven: 0.2, decay: 0.25 }, note: '30–60 days. Near the money, a balance of cost and decay.' },
  { id: 'long', label: 'Long-term', minDte: 60, maxDte: 180, delta: 0.6, band: 0.25, maxDecay: 0.015, allowItm: true, weights: { liquidity: 0.3, delta: 0.25, breakeven: 0.15, decay: 0.3 }, note: '2–6 months. Slightly in the money to keep decay low.' },
  { id: 'leap', label: 'LEAPS', minDte: 180, maxDte: 800, delta: 0.8, band: 0.2, maxDecay: 0.006, allowItm: true, weights: { liquidity: 0.3, delta: 0.25, breakeven: 0.1, decay: 0.35 }, note: '6+ months, deep in the money. Behaves like owning the stock for a fraction of the cash; the time value is the cost.' },
];

export interface HorizonPick {
  expiry: string;
  dte: number;
  side: OptionSide;
  contract: OptionChainData;
  mid: number;
  spreadPct: number;
  delta: number;
  itm: boolean;
  /** Price paid for time (not for being in the money), per share, and as a share of the price */
  extrinsic: number;
  extrinsicPct: number;
  /** Time value lost per day as a fraction of the price (straight-line) */
  decayPerDay: number;
  /** Price the stock must reach at expiry to break even, and the move that takes */
  breakeven: number;
  breakevenMove: number;
  /** Most you can lose on one contract */
  maxLoss: number;
  score: number;
  grade: OptionGrade;
  parts: { liquidity: number; delta: number; breakeven: number; decay: number };
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export const rateForHorizon = (h: Horizon, side: OptionSide, expiry: string, c: OptionChainData, spot: number, now = Date.now()): HorizonPick | null => {
  const dte = daysToExpiry(expiry, now);
  if (dte < h.minDte || dte > h.maxDte) return null;
  if (!(c.bid > 0) || !(c.ask >= c.bid)) return null;
  if (!(c.impliedVolatility >= 0.05) || c.impliedVolatility > 5) return null;
  const mid = (c.bid + c.ask) / 2;
  if (mid < 0.05) return null;
  const itm = side === 'call' ? c.strike < spot : c.strike > spot;
  if (itm && !h.allowItm) return null;

  const years = Math.max(dte, 0.25) / 365;
  const delta = optionDelta(side, spot, c.strike, c.impliedVolatility, years);
  // a contract far from the horizon's delta is a different trade (lottery ticket, or just the stock): not offered
  if (Math.abs(delta - h.delta) > h.band * 1.2) return null;
  const intrinsic = Math.max(0, side === 'call' ? spot - c.strike : c.strike - spot);
  const extrinsic = Math.max(0, mid - intrinsic);
  const spreadPct = (c.ask - c.bid) / mid;
  const decayPerDay = extrinsic / Math.max(dte, 1) / mid;
  const breakeven = side === 'call' ? c.strike + mid : c.strike - mid;
  const breakevenMove = (breakeven - spot) / spot;
  const expected = c.impliedVolatility * Math.sqrt(years);
  const beVsExpected = Math.abs(breakevenMove) / expected;

  const oi = clamp01(Math.log10(1 + c.openInterest) / Math.log10(1 + 5000));
  const vol = clamp01(Math.log10(1 + c.volume) / Math.log10(1 + 1000));
  const parts = {
    liquidity: 0.5 * clamp01(1 - spreadPct / 0.2) + 0.25 * oi + 0.25 * vol,
    delta: clamp01(1 - Math.abs(delta - h.delta) / h.band),
    // for in-the-money contracts the break-even is the stock moving only slightly against you: scored by how far it is, vs the expected move
    breakeven: itm ? clamp01(1 - Math.max(0, breakevenMove * (side === 'call' ? 1 : -1)) / Math.max(expected, 1e-6) / 1.5) : clamp01(1 - beVsExpected / 1.5),
    decay: clamp01(1 - decayPerDay / h.maxDecay),
  };
  let score = 100 * (h.weights.liquidity * parts.liquidity + h.weights.delta * parts.delta + h.weights.breakeven * parts.breakeven + h.weights.decay * parts.decay);
  if (spreadPct > 0.5) score = Math.min(score, 44);
  else if (spreadPct > 0.25) score = Math.min(score, 74);
  return {
    expiry, dte, side, contract: c, mid, spreadPct, delta, itm, extrinsic, extrinsicPct: extrinsic / mid, decayPerDay,
    breakeven, breakevenMove, maxLoss: mid * 100, score, grade: gradeFor(score), parts,
  };
};

export const rankHorizon = (
  h: Horizon,
  side: OptionSide,
  chains: { expiry: string; calls: OptionChainData[]; puts: OptionChainData[] }[],
  spot: number,
  limit = 6,
  now = Date.now()
): HorizonPick[] => {
  const out: HorizonPick[] = [];
  for (const ch of chains) for (const c of side === 'call' ? ch.calls : ch.puts) {
    const r = rateForHorizon(h, side, ch.expiry, c, spot, now);
    if (r) out.push(r);
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
};

/** Expiries inside a horizon's window, nearest the middle of it first (a few are enough to find the best contract) */
export const horizonExpiries = (h: Horizon, dates: string[], max = 3, now = Date.now()): string[] => {
  const mid = (h.minDte + Math.min(h.maxDte, h.minDte * 3)) / 2;
  return dates
    .filter((d) => { const dte = daysToExpiry(d, now); return dte >= h.minDte && dte <= h.maxDte; })
    .sort((a, b) => Math.abs(daysToExpiry(a, now) - mid) - Math.abs(daysToExpiry(b, now) - mid))
    .slice(0, max);
};
