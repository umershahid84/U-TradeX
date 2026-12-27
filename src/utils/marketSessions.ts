// US equity trading sessions, in New York time, with market holidays and 1 pm early closes.
import { closeMinutes, isTradingDay, nextDate } from './marketCalendar';

export type Session = 'pre' | 'regular' | 'post' | 'overnight' | 'closed';

export const SESSION_LABEL: Record<Session, string> = {
  pre: 'Pre-market',
  regular: 'Market open',
  post: 'After hours',
  overnight: 'Overnight',
  closed: 'Closed',
};

export const SESSION_COLOR: Record<Session, string> = {
  pre: '#42a5f5',
  regular: '#26a69a',
  post: '#ffa726',
  overnight: '#9575cd',
  closed: '#787b9a',
};

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export const sessionAt = (ms: number): Session => {
  const p: Record<string, string> = {};
  fmt.formatToParts(new Date(ms)).forEach((x) => (p[x.type] = x.value));
  const date = `${p.year}-${p.month}-${p.day}`;
  const mins = +p.hour * 60 + +p.minute;

  // the overnight session runs from 8 pm into the next trading day's 4 am
  if (mins >= 20 * 60) return isTradingDay(nextDate(date)) ? 'overnight' : 'closed';
  if (!isTradingDay(date)) return 'closed';
  if (mins < 4 * 60) return 'overnight';
  if (mins < 9 * 60 + 30) return 'pre';
  const close = closeMinutes(date);
  if (mins < close) return 'regular';
  // after an early close, after-hours trading ends at 5 pm
  return mins < (close < 16 * 60 ? 17 * 60 : 20 * 60) ? 'post' : 'closed';
};

export interface SessionBand {
  session: Session;
  /** First and last bar time (ms) in the band */
  start: number;
  end: number;
}

export interface SessionGap {
  /** Last bar before and first bar after the gap (ms) */
  from: number;
  to: number;
  kind: 'overnight' | 'closed';
}

/** True when the bars are intraday (spaced under a day apart) so sessions are meaningful */
export const isIntraday = (data: { time: number }[]): boolean =>
  data.length > 1 && data[1].time - data[0].time < 20 * 60 * 60 * 1000;

/** Groups consecutive bars of the same session, and finds the gaps where no bars exist overnight */
export const buildSessionLayout = (data: { time: number }[]): { bands: SessionBand[]; gaps: SessionGap[] } => {
  const bands: SessionBand[] = [];
  const gaps: SessionGap[] = [];
  if (!isIntraday(data)) return { bands, gaps };

  const diffs = data.slice(1).map((d, i) => d.time - data[i].time).sort((a, b) => a - b);
  const barMs = diffs[Math.floor(diffs.length / 2)];

  data.forEach((d, i) => {
    const session = sessionAt(d.time);
    const band = bands[bands.length - 1];
    if (band && band.session === session && d.time - band.end <= barMs * 2) band.end = d.time;
    else bands.push({ session, start: d.time, end: d.time });

    if (i > 0 && d.time - data[i - 1].time > barMs * 3) {
      const mid = (d.time + data[i - 1].time) / 2;
      const s = sessionAt(mid);
      if (s === 'overnight' || s === 'closed') gaps.push({ from: data[i - 1].time, to: d.time, kind: s });
    }
  });
  return { bands, gaps };
};
