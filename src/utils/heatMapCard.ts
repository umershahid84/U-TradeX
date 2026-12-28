import { drawLogo, roundRect } from './pnlCard';
import { treemap, type Box } from './treemap';

export interface HeatStock { symbol: string; size: number; name: string; price: number | null; change: number | null }
export interface HeatSector { name: string; size: number; change: number | null; up: number; down: number; stocks: HeatStock[] }
/** What the image shows, taken when the button is pressed: later prices do not change it */
export interface HeatMapCardData {
  /** All sectors, or the one that was opened */
  sectors: HeatSector[];
  one: boolean;
  list: boolean;
  /** "Live, Moomoo" */
  source: string;
  /** "Since close" when that move is shown instead of the day's */
  move: string;
  at: number;
}

export const STOCK_RANGE = 3;
export const heatPct = (n: number | null) => (n === null ? '—' : Math.abs(n) < 0.005 ? '0.00%' : `${n > 0 ? '+' : ''}${n.toFixed(2)}%`);
export const byMove = <T extends { change: number | null }>(l: T[]) => [...l].sort((a, b) => (b.change ?? -1e9) - (a.change ?? -1e9));

const W = 1920, H = 1200, PAD = 32, TOP = 116, FOOT = 52, SCALE = 1.25;
const FONT = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
// the tile colours of HeatMap.css
const UP = [11, 122, 95], DOWN = [191, 48, 56], FLAT = [67, 74, 88];
const fill = (n: number | null) => {
  if (n === null) return '#2a2f3a';
  const k = Math.min(1, Math.abs(n) / STOCK_RANGE);
  return `rgb(${FLAT.map((f, i) => Math.round(f + ((n >= 0 ? UP : DOWN)[i] - f) * k)).join(',')})`;
};

/** The heat map (or its list) as an image, with every company whatever the size of the screen */
export function renderHeatMapCard(d: HeatMapCardData, opts: { theme: 'dark' | 'light' }): HTMLCanvasElement {
  const dark = opts.theme === 'dark';
  const text = dark ? '#f1f4fa' : '#141922', sub = dark ? '#9aa4b8' : '#566074', page = dark ? '#0a0d12' : '#f4f6fa';
  const tone = (n: number | null) => (n === null || Math.abs(n) < 0.005 ? sub : n > 0 ? (dark ? '#33c7a6' : '#0a7d67') : dark ? '#ff7272' : '#c9302f');
  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = page;
  ctx.fillRect(0, 0, W, H);

  const put = (s: string, x: number, y: number, size: number, weight: number, color: string, align: CanvasTextAlign = 'left') => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(s, x, y);
    return ctx.measureText(s).width;
  };
  /** Shortened with … to fit */
  const fit = (s: string, width: number, size: number, weight: number) => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    let t = s;
    while (t && ctx.measureText(t === s ? t : `${t}…`).width > width) t = t.slice(0, -1);
    return t === s ? s : `${t.trimEnd()}…`;
  };

  // heading
  drawLogo(ctx, PAD, 28, 50);
  const one = d.one ? d.sectors[0] : null;
  const w = put(one ? one.name : 'Sector heat map', PAD + 66, 58, 30, 700, text);
  if (one) put(heatPct(one.change), PAD + 82 + w, 58, 30, 700, tone(one.change));
  const up = d.sectors.reduce((a, s) => a + s.up, 0), down = d.sectors.reduce((a, s) => a + s.down, 0);
  put(`${up} up · ${down} down${d.move ? ` · ${d.move}` : ''}`, PAD + 66, 86, 18, 500, sub);
  const brand = put('X', W - PAD, 58, 26, 700, '#ffb300', 'right');
  put('U-Trade', W - PAD - brand, 58, 26, 700, text, 'right');
  const at = new Date(d.at);
  put(`${at.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' })} · ${at.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} ET · ${d.source}`, W - PAD, 86, 18, 500, sub, 'right');

  const area: Box = { x: PAD, y: TOP, w: W - PAD * 2, h: H - TOP - FOOT };
  const tile = (s: HeatStock, b: Box) => {
    ctx.fillStyle = fill(s.change);
    if (b.w <= 3 || b.h <= 3) return ctx.fillRect(b.x, b.y, b.w, b.h);
    roundRect(ctx, b.x + 1, b.y + 1, b.w - 2, b.h - 2, Math.min(3, (b.w - 2) / 2, (b.h - 2) / 2));
    ctx.fill();
    const fs = Math.min(34, b.w / (s.symbol.length * 0.72 + 0.6), b.h / 1.5);
    if (fs < 7) return;
    const small = Math.min(18, Math.max(8, fs * 0.62), b.w / 4.6);
    const two = b.h > fs * 2.2 && small >= 7;
    const mid = b.y + b.h / 2, x = b.x + b.w / 2;
    put(s.symbol, x, two ? mid + fs * 0.05 : mid + fs * 0.36, fs, 700, '#fff', 'center');
    if (two) put(heatPct(s.change), x, mid + fs * 0.12 + small * 1.05, small, 500, '#fff', 'center');
  };

  if (d.list) {
    const rows = one
      ? byMove(one.stocks).map((s) => ({ a: s.symbol, b: s.name, change: s.change }))
      : byMove(d.sectors).map((s) => ({ a: s.name, b: `${s.up} up · ${s.down} down`, change: s.change }));
    const cols = rows.length > 48 ? 3 : rows.length > 16 ? 2 : 1;
    const per = Math.ceil(rows.length / cols), gap = 40, cw = (area.w - gap * (cols - 1)) / cols, rh = Math.min(82, area.h / per);
    const fs = Math.min(28, rh * 0.52);
    rows.forEach((r, i) => {
      const x = area.x + Math.floor(i / per) * (cw + gap), y = area.y + (i % per) * rh, base = y + rh / 2 + fs * 0.35;
      ctx.fillStyle = dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)';
      ctx.fillRect(x, y + rh - 1, cw, 1);
      const left = Math.max(put(r.a, x + 4, base, fs, 700, text) + 18, one ? fs * 4.4 : 380);
      put(fit(r.b, cw - left - fs * 5, fs * 0.8, 500), x + left, base, fs * 0.8, 500, sub);
      put(heatPct(r.change), x + cw - 4, base, fs, 700, tone(r.change), 'right');
    });
  } else if (one) {
    const boxes = treemap(one.stocks.map((s) => s.size), area);
    one.stocks.forEach((s, i) => tile(s, boxes[i]));
  } else {
    const boxes = treemap(d.sectors.map((s) => s.size), area);
    d.sectors.forEach((s, i) => {
      const b = boxes[i];
      const move = heatPct(s.change);
      ctx.font = `700 15px ${FONT}`;
      const name = fit(s.name, b.w - ctx.measureText(move).width - 16, 15, 700);
      const nw = put(name, b.x + 4, b.y + 17, 15, 700, text);
      put(move, b.x + 11 + nw, b.y + 17, 15, 700, tone(s.change));
      const inner = treemap(s.stocks.map((x) => x.size), { x: b.x + 1, y: b.y + 23, w: b.w - 2, h: b.h - 24 });
      s.stocks.forEach((x, k) => tile(x, inner[k]));
    });
  }

  // legend
  const y = H - 24;
  let x = PAD;
  if (!d.list) {
    x += put(`-${STOCK_RANGE}%`, x, y, 16, 500, sub) + 10;
    const g = ctx.createLinearGradient(x, 0, x + 150, 0);
    g.addColorStop(0, fill(-STOCK_RANGE)); g.addColorStop(0.5, fill(0)); g.addColorStop(1, fill(STOCK_RANGE));
    ctx.fillStyle = g;
    roundRect(ctx, x, y - 11, 150, 10, 5);
    ctx.fill();
    x += 160;
    x += put(`+${STOCK_RANGE}%`, x, y, 16, 500, sub) + 24;
  }
  put(`S&P 500 companies${d.list ? '' : ', sized by company size'}. A sector's move is the average of its companies, weighted by size.`, x, y, 16, 500, sub);
  return canvas;
}
