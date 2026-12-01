// A record of the 0DTE "best calls and puts" the app suggested, and what each was worth later the same day.
// It keeps the picks as they were shown (no hindsight) so the results can be judged honestly.

export interface PickEntry {
  id: string;
  /** New York date and the slot it was taken at, e.g. "10:30" */
  date: string;
  slot: string;
  symbol: string;
  side: 'call' | 'put';
  strike: number;
  expiry: string;
  rank: number;
  grade: string;
  score: number;
  spot: number;
  /** Estimated fill at the time (bid/ask midpoint) */
  entry: number;
  /** Latest midpoint seen, and when */
  last: number;
  lastAt: number;
  /** Highest midpoint seen after the pick (what a perfect exit could have got) */
  high: number;
  /** True once a quote from the last 10 minutes of the session (3:50 pm ET or later) was seen */
  closed: boolean;
}

const KEY = 'pickLog';
const MAX = 3000;

export const loadPicks = (): PickEntry[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

export const savePicks = (list: PickEntry[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
  } catch {
    /* storage unavailable */
  }
};

export const pickPct = (p: PickEntry) => (p.entry > 0 ? (p.last / p.entry - 1) * 100 : 0);

export interface PickStats { n: number; winPct: number; avgPct: number; medianPct: number; bestExitAvgPct: number }

export const pickStats = (list: PickEntry[]): PickStats => {
  const n = list.length;
  if (!n) return { n: 0, winPct: 0, avgPct: 0, medianPct: 0, bestExitAvgPct: 0 };
  const r = list.map(pickPct).sort((a, b) => a - b);
  const avg = r.reduce((s, x) => s + x, 0) / n;
  return {
    n,
    winPct: (r.filter((x) => x > 0).length / n) * 100,
    avgPct: avg,
    medianPct: r[Math.floor(n / 2)],
    bestExitAvgPct: list.reduce((s, p) => s + (p.entry > 0 ? (p.high / p.entry - 1) * 100 : 0), 0) / n,
  };
};
