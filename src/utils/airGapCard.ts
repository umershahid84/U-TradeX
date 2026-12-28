import { sourceLabel } from '../services/realMarketData';
import type { GapAlert } from '../hooks/useAirGapScanner';
import { trendNote, type AirGapSetup, type CurlSetup } from './airGap';
import { ScanTf, asOfText, scanTf } from './airGapTimeframes';
import { CARD_H, CARD_W, drawLogo, roundRect } from './pnlCard';

/** What a card shows. It is a snapshot: the scan goes on behind it, the card does not change. */
export type AirGapCardData = { list: string; tf: ScanTf; madeAt: number } & (
  | { kind: 'idea'; setup: AirGapSetup; rank?: number }
  | { kind: 'setups'; title: string; rows: AirGapSetup[] }
  | { kind: 'alerts'; rows: GapAlert[] }
  | { kind: 'curls'; rows: CurlSetup[] }
);

/** The most rows on one card; the rest is counted at the bottom */
const MAX_ROWS = 15;
const FONT = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
const UP = '#26a69a', DOWN = '#ef5350', BLUE = '#5c7cfa', AMBER = '#ffb300';
const money = (n: number) => `$${n.toFixed(2)}`;
const et = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });

export const airGapCardTitle = (d: AirGapCardData): string =>
  d.kind === 'idea' ? `Air gap idea · ${d.setup.symbol}` : d.kind === 'setups' ? d.title : d.kind === 'alerts' ? "Today's alerts" : 'Possible 5/12 curl';
export const airGapCardFile = (d: AirGapCardData): string =>
  `air-gap-${d.kind === 'idea' ? d.setup.symbol : d.kind === 'setups' ? d.title.replace(' air gaps', '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : d.kind}`;

type Align = 'left' | 'right';

/** A shareable image of one air gap idea, a ranked list, today's alerts or the possible curls */
export function renderAirGapCard(d: AirGapCardData, opts: { theme: 'dark' | 'light' }): HTMLCanvasElement {
  const dark = opts.theme === 'dark';
  const text = dark ? '#f1f2fa' : '#161a33', sub = dark ? '#9a9fc2' : '#565b7d';
  const chipBg = dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)', line = dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.10)';
  const upText = dark ? UP : '#0b7a6e', downText = dark ? DOWN : '#c62828';
  const count = d.kind === 'idea' ? 0 : Math.min(MAX_ROWS, d.rows.length);
  const more = d.kind === 'idea' ? 0 : d.rows.length - count;
  const TOP = 262, ROW = 56;
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = d.kind === 'idea' ? CARD_H : TOP + Math.max(1, count) * ROW + (more ? 44 : 0) + 62;
  const H = canvas.height;
  const ctx = canvas.getContext('2d')!;
  const accent = d.kind === 'idea' ? (d.setup.side === 'long' ? UP : DOWN) : BLUE;

  const bg = ctx.createLinearGradient(0, 0, CARD_W, H);
  bg.addColorStop(0, dark ? '#0a0e27' : '#ffffff');
  bg.addColorStop(1, dark ? '#101636' : '#eef0fb');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CARD_W, H);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 14, H);

  const put = (s: string, x: number, y: number, size: number, weight: number, color: string, align: Align = 'left') => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(s, x, y);
    ctx.textAlign = 'left';
    return ctx.measureText(s).width;
  };

  // brand and time
  drawLogo(ctx, 64, 40, 52);
  ctx.textBaseline = 'alphabetic';
  const w = put('U-Trade', 128, 76, 28, 700, text);
  put('X', 128 + w, 76, 28, 700, AMBER);
  put(`${new Date(d.madeAt).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' })} · ${et(d.madeAt)} ET`, CARD_W - 64, 74, 20, 500, sub, 'right');

  let cx = 64;
  const chip = (label: string, y: number, fill = chipBg, color = text) => {
    ctx.font = `700 21px ${FONT}`;
    const cw = ctx.measureText(label).width + 30;
    ctx.fillStyle = fill;
    roundRect(ctx, cx, y, cw, 38, 19);
    ctx.fill();
    put(label, cx + 15, y + 27, 21, 700, color);
    cx += cw + 10;
  };
  const tf = `${scanTf(d.tf).label} candles`;
  const footer = 'A rule-based screen of price and EMA clouds. Educational, not a prediction or advice.';

  if (d.kind === 'idea') {
    const s = d.setup;
    const long = s.side === 'long';
    put(s.symbol, 64, 172, 72, 800, text);
    put(money(s.price), CARD_W - 64, 172, 56, 700, text, 'right');
    chip(long ? '▲ BULLISH' : '▼ BEARISH', 192, accent, '#ffffff');
    chip(s.state === 'setup' ? 'FORMING' : s.state.toUpperCase(), 192);
    chip(tf, 192);
    if (d.rank) chip(`#${d.rank} · ${d.list}`, 192);
    const note = trendNote(s);
    ctx.font = `700 21px ${FONT}`;
    // the longer wording when the row has space for it
    if (note) chip(cx + ctx.measureText(note.full).width + 30 <= CARD_W - 40 ? note.full : note.short, 192, 'rgba(255,179,0,0.22)', dark ? AMBER : '#8a5a00');

    const box = (i: number, label: string, value: string, note: string, color: string) => {
      const bw = 344, x = 64 + i * (bw + 20);
      ctx.fillStyle = chipBg;
      roundRect(ctx, x, 256, bw, 124, 14);
      ctx.fill();
      put(label, x + 20, 290, 18, 700, sub);
      put(value, x + 20, 336, 42, 800, color);
      put(note, x + 20, 364, 18, 500, sub);
    };
    box(0, 'ENTRY', money(s.entry), 'edge of the 5/12 cloud', text);
    box(1, 'STOP', money(s.stop), `risk ${money(s.risk)} · ${s.riskPct.toFixed(1)}%`, downText);
    box(2, `TARGET · ${s.targetLabel}`, money(s.target), `room ${money(s.room)} · ${s.roomPct.toFixed(1)}%`, upText);

    // where price sits between the stop and the target
    const pos = s.target === s.stop ? 0 : Math.max(0, Math.min(1, (s.price - s.stop) / (s.target - s.stop)));
    const bx = 64, bw = CARD_W - 128, by = 418;
    const g = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    g.addColorStop(0, DOWN);
    g.addColorStop(1, UP);
    ctx.fillStyle = g;
    roundRect(ctx, bx, by, bw, 12, 6);
    ctx.fill();
    ctx.fillStyle = text;
    roundRect(ctx, bx + pos * bw - 4, by - 7, 8, 26, 4);
    ctx.fill();
    put('stop', bx, by + 40, 18, 600, sub);
    put('target', bx + bw, by + 40, 18, 600, sub, 'right');
    if (pos > 0.08 && pos < 0.9) put('now', bx + pos * bw - 18, by + 40, 18, 700, text);

    const stats: [string, string][] = [
      ['Room', `${s.roomAtr.toFixed(1)} ATR`],
      ['Reward : risk', `${s.rr.toFixed(1)} : 1`],
      ["Day's range left", s.atrLeft === null ? 'unknown' : money(s.atrLeft)],
      ['Covers the move', s.reach === null ? 'unknown' : s.reach >= 1 ? 'yes' : 'no'],
    ];
    stats.forEach(([a, b], i) => {
      const x = 64 + i * 272;
      put(a.toUpperCase(), x, 510, 17, 600, sub);
      put(b, x, 546, 30, 700, text);
    });
    put(s.state === 'target' ? `Price has reached the ${s.targetLabel}.` : `Empty space ${long ? 'up' : 'down'} to the ${s.targetLabel}: no EMA cloud in the way.`, 64, 596, 22, 500, text);
    put(`Candles as of ${asOfText(s.asOf, d.tf)} · ${sourceLabel(s.source)}`, 64, 626, 18, 500, sub);
    put(footer, 64, H - 20, 16, 500, sub);
    return canvas;
  }

  put(airGapCardTitle(d), 64, 156, 52, 800, text);
  chip(d.list, 176);
  if (d.kind !== 'alerts') chip(tf, 176);
  const asOf = d.kind === 'alerts' ? 0 : d.rows.reduce((m, r) => Math.max(m, r.asOf), 0);
  if (asOf) chip(`as of ${asOfText(asOf, d.tf)}`, 176);
  if (d.kind === 'alerts') {
    chip(`${d.rows.filter((a) => a.type === 'entry').length} entries`, 176);
    chip(`${d.rows.filter((a) => a.type === 'target').length} targets hit`, 176);
  }

  type Cell = [string, string?, number?]; // text, colour, weight
  const cols: [string, number, Align][] =
    d.kind === 'setups'
      ? [['#', 64, 'left'], ['SYMBOL', 108, 'left'], ['SIDE', 236, 'left'], ['PRICE', 480, 'right'], ['ENTRY', 610, 'right'], ['STOP', 740, 'right'], ['TARGET', 870, 'right'], ['ROOM', 1010, 'right'], ['R/R', CARD_W - 64, 'right']]
      : d.kind === 'alerts'
        ? [['TIME', 64, 'left'], ['SYMBOL', 190, 'left'], ['ALERT', 330, 'left'], ['ENTRY', 700, 'right'], ['TARGET', 850, 'right'], ['ROOM', 1000, 'right'], ['CANDLES', CARD_W - 64, 'right']]
        : [['SYMBOL', 64, 'left'], ['DIRECTION', 230, 'left'], ['PRICE', 640, 'right'], ['5/12 GAP', 850, 'right'], ['CROSS IN ABOUT', CARD_W - 64, 'right']];
  const cells: Cell[][] =
    d.kind === 'setups'
      ? d.rows.slice(0, count).map((s, i) => [
          [String(i + 1), sub], [s.symbol, text, 800],
          [`${s.side === 'long' ? '▲' : '▼'} ${s.state === 'setup' ? 'forming' : s.state}`, s.side === 'long' ? upText : downText, 700],
          [money(s.price)], [money(s.entry)], [money(s.stop), downText], [money(s.target), upText], [`${s.roomAtr.toFixed(1)} ATR`], [s.rr.toFixed(1), undefined, 700],
        ])
      : d.kind === 'alerts'
        ? d.rows.slice(0, count).map((a) => [
            [et(a.time), sub], [a.symbol, text, 800],
            [a.type === 'target' ? 'target hit' : a.side === 'long' ? '▲ long entry' : '▼ short entry', a.type === 'target' || a.side === 'long' ? upText : downText, 700],
            [money(a.entry)], [money(a.target), upText], [`${a.roomAtr.toFixed(1)} ATR`], [a.tf ? scanTf(a.tf).label : '—', sub],
          ])
        : d.rows.slice(0, count).map((c) => [
            [c.symbol, text, 800], [c.side === 'up' ? '▲ curling up' : '▼ curling down', c.side === 'up' ? upText : downText, 700],
            [money(c.price)], [`${c.gapAtr.toFixed(2)} ATR`], [c.eta === null ? '—' : `${c.eta} candle${c.eta === 1 ? '' : 's'}`],
          ]);
  cols.forEach(([label, x, align]) => put(label, x, TOP - 12, 16, 700, sub, align));
  cells.forEach((row, r) => {
    const y = TOP + r * ROW;
    ctx.fillStyle = line;
    ctx.fillRect(64, y, CARD_W - 128, 1);
    row.forEach(([s, color, weight], i) => put(s, cols[i][1], y + 37, 23, weight ?? 500, color ?? text, cols[i][2]));
  });
  if (!cells.length) put('Nothing to show right now.', 64, TOP + 37, 23, 500, sub);
  if (more) put(`and ${more} more`, 64, TOP + count * ROW + 30, 20, 600, sub);
  put(d.kind === 'curls' ? 'An early warning: the 5 and 12 EMA may cross. It fails more often than a close through the cloud. Not advice.' : footer, 64, H - 22, 16, 500, sub);
  return canvas;
}
