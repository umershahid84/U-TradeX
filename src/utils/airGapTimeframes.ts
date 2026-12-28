import { ChartData } from '../types';
import { aggregateBars } from './htfEma';
import { etClock } from './lateDay';
import { closeMinutes, isTradingDay } from './marketCalendar';

const MIN = 60_000;

/** Candle sizes the Air Gap scanner offers. The slowest cloud is the 200 EMA, so each range holds more than 210 candles. */
export const SCAN_TFS = [
  { value: '1m', label: '1 min', ms: MIN, fetch: '1m', range: '5d' },
  { value: '2m', label: '2 min', ms: 2 * MIN, fetch: '2m', range: '5d' },
  { value: '5m', label: '5 min', ms: 5 * MIN, fetch: '5m', range: '5d' },
  { value: '10m', label: '10 min', ms: 10 * MIN, fetch: '5m', range: '1mo' },
  { value: '15m', label: '15 min', ms: 15 * MIN, fetch: '15m', range: '1mo' },
  { value: '30m', label: '30 min', ms: 30 * MIN, fetch: '30m', range: '1mo' },
  { value: '1h', label: '1 hour', ms: 60 * MIN, fetch: '1h', range: '3mo' },
  { value: '4h', label: '4 hours', ms: 240 * MIN, fetch: '1h', range: '6mo' },
  { value: '1d', label: 'Daily', ms: 1440 * MIN, fetch: '1d', range: '2y' },
] as const;
export type ScanTf = (typeof SCAN_TFS)[number]['value'];
export const scanTf = (v: string) => SCAN_TFS.find((t) => t.value === v) ?? SCAN_TFS[2];

/** Regular-session hourly candles as two a day, split at about 1:30 pm like the 4-hour chart */
const halfDays = (hourly: ChartData[]): ChartData[] => {
  const out: ChartData[] = [];
  let key = '';
  for (const b of hourly) {
    const c = etClock(b.time);
    const k = `${c.date}|${c.minutes < 13 * 60 ? 'am' : 'pm'}`;
    const last = out[out.length - 1];
    if (last && k === key) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    } else out.push({ ...b });
    key = k;
  }
  return out;
};

/** The fetched candles as the chosen size */
export const toScanBars = (tf: ScanTf, bars: ChartData[]): ChartData[] => (tf === '10m' ? aggregateBars(bars, 10 * MIN) : tf === '4h' ? halfDays(bars) : bars);

/** How long after its break a setup may still raise an alert (daily: long enough for a weekend and a holiday) */
export const alertWindow = (ms: number): number => (ms >= 1440 * MIN ? 4.5 * 1440 * MIN : Math.max(ms, 5 * MIN) * 8);

/** The scanner reads regular-session candles: outside 9:30 to the close nothing new arrives */
export const marketClosed = (now = Date.now()): boolean => {
  const c = etClock(now);
  return !isTradingDay(c.date) || c.minutes < 9 * 60 + 30 || c.minutes >= closeMinutes(c.date);
};

/** "3:45 PM ET", or the date for daily candles */
export const asOfText = (ms: number, tf: ScanTf): string =>
  tf === '1d'
    ? new Date(ms).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' })
    : `${new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} ET`;

/** 1 and 2 minute breaks are over before a long list has been read once */
export const tfHint = (tf: ScanTf, symbols: number): string => (scanTf(tf).ms <= 2 * MIN && symbols > 120 ? `${scanTf(tf).label} moves are over before a list this long has been read once. Use a short list, such as your watchlist.` : '');
