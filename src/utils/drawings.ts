// The user's own chart drawings: what they are, where they are kept, and how their times map to places on the time axis.
import { ChartData } from '../types';
import { holidayName } from './marketCalendar';

export type DrawKind = 'trendline' | 'horizontal' | 'vertical' | 'rectangle' | 'fibonacci' | 'measure';
export type DrawingTool = 'none' | DrawKind;

/** A place on the chart: t in seconds, p in dollars. Both stay true on every timeframe. */
export interface Anchor { t: number; p: number }

export interface DrawStyle {
  color: string;
  width: number;
  /** As in lightweight-charts: 0 solid, 1 dotted, 2 dashed */
  line: 0 | 1 | 2;
  /** Carry the line on past its ends: 0 no, 1 to the right, 2 both ways (trend lines and Fibonacci) */
  extend: 0 | 1 | 2;
}

export interface Drawing extends DrawStyle {
  id: string;
  kind: DrawKind;
  a: Anchor;
  b: Anchor;
  locked?: boolean;
}

export const DRAW_COLORS = ['#2f80ff', '#26a69a', '#ef5350', '#ffb300', '#ab47bc', '#ff7043', '#90a4ae', '#ffffff'];
export const FIB_LEVELS: { r: number; color: string }[] = [
  { r: 0, color: '#90a4ae' }, { r: 0.236, color: '#ef5350' }, { r: 0.382, color: '#ff9800' }, { r: 0.5, color: '#4caf50' },
  { r: 0.618, color: '#26a69a' }, { r: 0.786, color: '#42a5f5' }, { r: 1, color: '#90a4ae' },
];

const KINDS: DrawKind[] = ['trendline', 'horizontal', 'vertical', 'rectangle', 'fibonacci', 'measure'];
const BASE: DrawStyle = { color: '#2f80ff', width: 2, line: 0, extend: 0 };

const read = (key: string): unknown => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
};

const cleanStyle = (v: Partial<DrawStyle> | undefined): DrawStyle => ({
  color: typeof v?.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color) ? v.color : BASE.color,
  width: [1, 2, 3, 4].includes(v?.width as number) ? v!.width! : BASE.width,
  line: v?.line === 1 || v?.line === 2 ? v.line : 0,
  extend: v?.extend === 1 || v?.extend === 2 ? v.extend : 0,
});

/** New drawings start with the look last used for that kind */
export const styleFor = (kind: DrawKind): DrawStyle => cleanStyle((read('drawStyles') as Record<string, DrawStyle> | null)?.[kind]);
export const rememberStyle = (kind: DrawKind, s: DrawStyle) => {
  try { localStorage.setItem('drawStyles', JSON.stringify({ ...(read('drawStyles') as object | null), [kind]: cleanStyle(s) })); } catch { /* storage unavailable */ }
};

const storeKey = (symbol: string) => `drawings:${symbol}`;
const okAnchor = (a: Anchor | undefined): a is Anchor => !!a && Number.isFinite(a.t) && Number.isFinite(a.p);

export const loadDrawings = (symbol: string): Drawing[] => {
  const v = read(storeKey(symbol));
  if (!Array.isArray(v)) return [];
  return v
    .filter((d) => d && typeof d.id === 'string' && KINDS.includes(d.kind) && okAnchor(d.a) && okAnchor(d.b))
    .map((d) => ({ id: d.id, kind: d.kind, a: d.a, b: d.b, locked: !!d.locked, ...cleanStyle(d) }));
};
export const saveDrawings = (symbol: string, list: Drawing[]) => {
  try {
    if (list.length) localStorage.setItem(storeKey(symbol), JSON.stringify(list));
    else localStorage.removeItem(storeKey(symbol));
  } catch { /* storage unavailable */ }
};

export const newDrawingId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const roundPrice = (p: number) => { const k = Math.abs(p) < 1 ? 10000 : 100; return Math.round(p * k) / k; };

const nyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** New York date and minute of the day */
const ny = (sec: number): { date: string; m: number } => {
  const p: Record<string, string> = {};
  for (const x of nyFormat.formatToParts(sec * 1000)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, m: +p.hour * 60 + +p.minute };
};
const nextDate = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Turns times into candle numbers and back. Inside the loaded candles that is a lookup. Before the first and past the last one it counts
 * the candles there would be, leaving out nights, weekends and holidays, so a line drawn on 5 days keeps its slope when only 1 day is shown.
 */
export class TimeMap {
  private times: number[] = [];
  private step = 60;
  private lo = 0;
  private hi = 1440;
  private everyDay = false;
  private outside = new Map<number, number>();
  private ahead: number[] = [];
  private behind: number[] = [];

  setBars(bars: ChartData[]) {
    const old = this.times;
    const n = bars.length;
    // the newest candle's price changes all the time; the times rarely do
    if (old.length === n && n && old[0] === bars[0].time / 1000 && old[n - 1] === bars[n - 1].time / 1000) return;
    this.times = bars.map((b) => b.time / 1000);
    this.outside.clear();
    this.ahead = [];
    this.behind = [];
    if (n < 2) return;
    const gaps = this.times.slice(-60).map((t, i, a) => (i ? t - a[i - 1] : 0)).slice(1).sort((x, y) => x - y);
    this.step = Math.max(1, gaps[Math.floor(gaps.length / 2)]);
    this.lo = 1440;
    this.hi = 0;
    this.everyDay = false;
    for (const t of this.times.slice(-1200)) {
      const { date, m } = ny(t);
      this.lo = Math.min(this.lo, m);
      this.hi = Math.max(this.hi, m + this.step / 60);
      if (!this.everyDay && new Date(`${date}T12:00:00Z`).getUTCDay() === 6) this.everyDay = true;
    }
    this.hi = Math.min(1440, this.hi);
  }

  get length() { return this.times.length; }
  timeAt(i: number) { return this.times[i]; }

  private trades(date: string) {
    if (this.everyDay) return true;
    const w = new Date(`${date}T12:00:00Z`).getUTCDay();
    return w !== 0 && w !== 6 && !holidayName(date);
  }

  /** How many candles fit between two times */
  private count(from: number, to: number): number {
    if (this.step >= 5 * 86_400) return (to - from) / this.step;
    const a = ny(from), b = ny(to);
    const daily = this.step >= 70_000;
    const clamp = (m: number) => Math.max(this.lo, Math.min(this.hi, m));
    if (a.date === b.date) return daily || !this.trades(a.date) ? 0 : (clamp(b.m) - clamp(a.m)) / (this.step / 60);
    let full = 0;
    let d = nextDate(a.date);
    for (let i = 0; d < b.date && i < 8000; i++, d = nextDate(d)) if (this.trades(d)) full++;
    if (daily) return full + (this.trades(b.date) ? 1 : 0);
    const minutes = (this.trades(a.date) ? this.hi - clamp(a.m) : 0) + full * (this.hi - this.lo) + (this.trades(b.date) ? clamp(b.m) - this.lo : 0);
    return minutes / (this.step / 60);
  }

  /** The candle a time belongs to. Below 0 is before the first one, length and up is still to come. */
  indexOf(t: number): number {
    const n = this.times.length;
    if (!n) return 0;
    const last = this.times[n - 1];
    if (t >= this.times[0] && t < last + this.step) {
      let a = 0, b = n - 1;
      while (a < b) {
        const mid = (a + b + 1) >> 1;
        if (this.times[mid] <= t) a = mid; else b = mid - 1;
      }
      return a;
    }
    const known = this.outside.get(t);
    if (known !== undefined) return known;
    const i = t < this.times[0] ? -Math.max(1, Math.round(this.count(t, this.times[0]))) : n - 1 + Math.max(1, Math.round(this.count(last, t)));
    if (this.outside.size > 3000) this.outside.clear();
    this.outside.set(t, i);
    return i;
  }

  /** One candle on or back from a time, over nights and closed days */
  private walk(t: number, dir: 1 | -1): number {
    if (this.step >= 5 * 86_400) return t + dir * this.step;
    const daily = this.step >= 70_000;
    let x = t + dir * (daily ? 86_400 : this.step);
    for (let i = 0; i < 30; i++) {
      const { date, m } = ny(x);
      const open = this.trades(date);
      if (daily) {
        if (open) return x;
        x += dir * 86_400;
      } else if (dir > 0) {
        if (open && m >= this.lo && m < this.hi) return x;
        x += (m < this.lo ? this.lo - m : 1440 - m + this.lo) * 60;
      } else {
        if (open && m >= this.lo && m < this.hi) return x;
        const end = this.hi - this.step / 60;
        x -= (m >= this.hi && open ? m - end : m + 1440 - end) * 60;
      }
    }
    return x;
  }

  timeOf(i: number): number {
    const n = this.times.length;
    if (!n) return 0;
    if (i >= 0 && i < n) return this.times[i];
    const list = i < 0 ? this.behind : this.ahead;
    const k = Math.min(5000, i < 0 ? -i : i - n + 1);
    while (list.length < k) list.push(this.walk(list.length ? list[list.length - 1] : i < 0 ? this.times[0] : this.times[n - 1], i < 0 ? -1 : 1));
    return list[k - 1];
  }
}
