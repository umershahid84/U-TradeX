// Chart primitive that paints the user's drawings (and the one being made), and answers what is under the pointer.
import type { IChartApi, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, IPrimitivePaneRenderer, IPrimitivePaneView, SeriesAttachedParameter, Time } from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { Anchor, Drawing, FIB_LEVELS, TimeMap } from '../utils/drawings';
import { ChartData } from '../types';

/** What was hit: an end or corner (a, b, c = a's time with b's price, d = b's time with a's price) or the drawing itself */
export type Part = 'a' | 'b' | 'c' | 'd' | 'body';
export interface Hit { id: string; part: Part }
interface Pt { x: number; y: number }
interface Seg { p: Pt; q: Pt }

const distance = (x: number, y: number, { p, q }: Seg) => {
  const dx = q.x - p.x, dy = q.y - p.y;
  const len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / len)) : 0;
  return Math.hypot(x - p.x - k * dx, y - p.y - k * dy);
};
const rgba = (hex: string, a: number) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;
const money = (p: number) => p.toFixed(Math.abs(p) < 1 ? 4 : 2);
const signed = (n: number, digits = 2) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(digits)}`;

export class UserDrawingsPrimitive implements ISeriesPrimitive<Time> {
  readonly map = new TimeMap();
  private chart: IChartApi | null = null;
  private series: ISeriesApi<'Candlestick'> | null = null;
  private requestUpdate: (() => void) | null = null;
  private drawings: Drawing[] = [];
  private draft: Drawing | null = null;
  private selected: string | null = null;
  private hovered: string | null = null;
  private light = false;

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<'Candlestick'>;
    this.requestUpdate = p.requestUpdate;
  }
  detached() { this.chart = null; this.series = null; this.requestUpdate = null; }

  setBars(bars: ChartData[]) { this.map.setBars(bars); this.requestUpdate?.(); }
  setTheme(light: boolean) { this.light = light; this.requestUpdate?.(); }
  show(drawings: Drawing[], draft: Drawing | null, selected: string | null, hovered: string | null) {
    this.drawings = drawings;
    this.draft = draft;
    this.selected = selected;
    this.hovered = hovered;
    this.requestUpdate?.();
  }

  private barX(i: number): number | null {
    const c = this.chart!.timeScale().timeToCoordinate(this.map.timeAt(i) as Time);
    return c === null ? null : (c as number);
  }
  xOf(index: number): number | null {
    const n = this.map.length;
    if (!this.chart || !n) return null;
    const inside = Math.max(0, Math.min(n - 1, index));
    const x = this.barX(inside);
    return x === null ? null : x + (index - inside) * this.chart.timeScale().options().barSpacing;
  }
  /** The candle position nearest to x, counting on past both ends */
  indexAt(x: number): number | null {
    const n = this.map.length;
    if (!this.chart || !n) return null;
    const first = this.barX(0), last = this.barX(n - 1);
    if (first === null || last === null) return null;
    const gap = this.chart.timeScale().options().barSpacing;
    if (x >= last) return n - 1 + Math.round((x - last) / gap);
    if (x <= first) return -Math.round((first - x) / gap);
    let a = 0, b = n - 1;
    while (b - a > 1) {
      const mid = (a + b) >> 1;
      const mx = this.barX(mid);
      if (mx === null) return null;
      if (mx <= x) a = mid; else b = mid;
    }
    return x - this.barX(a)! <= this.barX(b)! - x ? a : b;
  }
  yOf(p: number): number | null { const y = this.series?.priceToCoordinate(p); return y === null || y === undefined ? null : (y as number); }
  priceAt(y: number): number | null { const p = this.series?.coordinateToPrice(y); return p === null || p === undefined ? null : (p as number); }
  private at(a: Anchor): Pt | null {
    const x = this.xOf(this.map.indexOf(a.t)), y = this.yOf(a.p);
    return x === null || y === null ? null : { x, y };
  }
  private size() {
    return { w: this.chart!.timeScale().width(), h: this.chart!.panes()[0]?.getHeight() ?? 0 };
  }

  /** The straight parts of a drawing, for painting and for hitting */
  private lines(d: Drawing, a: Pt, b: Pt): Seg[] {
    const { w, h } = this.size();
    if (d.kind === 'horizontal') return [{ p: { x: 0, y: a.y }, q: { x: w, y: a.y } }];
    if (d.kind === 'vertical') return [{ p: { x: a.x, y: 0 }, q: { x: a.x, y: h } }];
    if (d.kind === 'trendline') return [this.extended(d, a, b, w)];
    if (d.kind === 'fibonacci') {
      const l = d.extend === 2 ? 0 : Math.min(a.x, b.x), r = d.extend ? w : Math.max(a.x, b.x);
      const out: Seg[] = [];
      for (const { r: k } of FIB_LEVELS) {
        const y = this.yOf(d.b.p + (d.a.p - d.b.p) * k);
        if (y !== null) out.push({ p: { x: l, y }, q: { x: r, y } });
      }
      return out;
    }
    const c = { x: a.x, y: b.y }, e = { x: b.x, y: a.y };
    return [{ p: a, q: e }, { p: e, q: b }, { p: b, q: c }, { p: c, q: a }];
  }
  private extended(d: Drawing, a: Pt, b: Pt, w: number): Seg {
    if (!d.extend || a.x === b.x) return { p: a, q: b };
    const [l, r] = a.x < b.x ? [a, b] : [b, a];
    const slope = (r.y - l.y) / (r.x - l.x);
    const at = (x: number): Pt => ({ x, y: l.y + slope * (x - l.x) });
    return { p: d.extend === 2 ? at(Math.min(l.x, 0)) : l, q: at(Math.max(r.x, w)) };
  }
  private handles(d: Drawing, a: Pt, b: Pt): { part: Part; x: number; y: number }[] {
    const { w, h } = this.size();
    if (d.kind === 'horizontal') return [{ part: 'body', x: w / 2, y: a.y }];
    if (d.kind === 'vertical') return [{ part: 'body', x: a.x, y: h / 2 }];
    const ends: { part: Part; x: number; y: number }[] = [{ part: 'a', ...a }, { part: 'b', ...b }];
    if (d.kind === 'rectangle') ends.push({ part: 'c', x: a.x, y: b.y }, { part: 'd', x: b.x, y: a.y });
    return ends;
  }

  /** What lies under a point; the selected drawing is tried first, then the newest */
  hit(x: number, y: number, tolerance: number): Hit | null {
    if (!this.chart || !this.series) return null;
    const order = [...this.drawings].reverse().sort((p, q) => Number(q.id === this.selected) - Number(p.id === this.selected));
    for (const d of order) {
      const a = this.at(d.a), b = this.at(d.b);
      if (!a || !b) continue;
      for (const g of this.handles(d, a, b)) if (Math.hypot(x - g.x, y - g.y) <= tolerance + 3) return { id: d.id, part: g.part };
      const segs = this.lines(d, a, b);
      if (d.kind === 'fibonacci') segs.push({ p: a, q: b });
      if (segs.some((s) => distance(x, y, s) <= tolerance)) return { id: d.id, part: 'body' };
      // the inside of a box only counts once it is selected, so a big box does not stop the chart from being dragged
      if (d.id === this.selected && d.kind === 'rectangle' && x > Math.min(a.x, b.x) && x < Math.max(a.x, b.x) && y > Math.min(a.y, b.y) && y < Math.max(a.y, b.y)) return { id: d.id, part: 'body' };
    }
    return null;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const out: ISeriesPrimitiveAxisView[] = [];
    const label = (d: Drawing, p: number) => {
      const y = this.yOf(p);
      if (y !== null) out.push({ coordinate: () => y, text: () => money(p), textColor: () => (d.color === '#ffffff' || d.color === '#ffb300' ? '#111111' : '#ffffff'), backColor: () => d.color });
    };
    for (const d of this.draft ? [...this.drawings, this.draft] : this.drawings) {
      if (d.kind === 'horizontal') label(d, d.a.p);
      else if ((d.id === this.selected || d === this.draft) && d.kind !== 'vertical') { label(d, d.a.p); label(d, d.b.p); }
    }
    return out;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const renderer: IPrimitivePaneRenderer = { draw: (t: CanvasRenderingTarget2D) => t.useMediaCoordinateSpace(({ context }) => this.paint(context)) };
    return [{ zOrder: () => 'top', renderer: () => renderer }];
  }

  private tag(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, color: string) {
    const { w, h } = this.size();
    const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14, height = lines.length * 15 + 7;
    const left = Math.max(2, Math.min(w - width - 2, x)), top = Math.max(2, Math.min(h - height - 2, y));
    ctx.fillStyle = this.light ? 'rgba(255, 255, 255, 0.94)' : 'rgba(18, 24, 33, 0.94)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(left, top, width, height, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = this.light ? '#131722' : '#e8edf5';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, left + 7, top + 11 + i * 15));
  }

  /** "+4.20 (+1.75%) · 12 bars · 1h 0m" */
  private change(d: Drawing): string[] {
    const diff = d.b.p - d.a.p;
    const bars = this.map.indexOf(d.b.t) - this.map.indexOf(d.a.t);
    const min = Math.round(Math.abs(d.b.t - d.a.t) / 60);
    const span = min >= 1440 ? `${Math.floor(min / 1440)}d ${Math.floor((min % 1440) / 60)}h` : min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
    return [`${signed(diff, Math.abs(d.a.p) < 1 ? 4 : 2)} (${signed(d.a.p ? (diff / d.a.p) * 100 : 0)}%)`, `${bars} bar${Math.abs(bars) === 1 ? '' : 's'} · ${span}`];
  }

  private paint(ctx: CanvasRenderingContext2D) {
    if (!this.chart || !this.series) return;
    const { w } = this.size();
    ctx.save();
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.lineCap = 'round';
    for (const d of this.draft ? [...this.drawings, this.draft] : this.drawings) {
      const a = this.at(d.a), b = this.at(d.b);
      if (!a || !b) continue;
      const active = d === this.draft || d.id === this.selected;
      const up = d.b.p >= d.a.p;
      const color = d.kind === 'measure' ? (up ? '#26a69a' : '#ef5350') : d.color === '#ffffff' && this.light ? '#131722' : d.color;
      ctx.setLineDash(d.line === 1 ? [1, d.width * 2 + 2] : d.line === 2 ? [7, 5] : []);
      ctx.lineWidth = d.width + (d.id === this.hovered && !active ? 0.8 : 0);
      ctx.strokeStyle = color;
      if (d.kind === 'rectangle' || d.kind === 'measure') {
        ctx.fillStyle = rgba(color, 0.14);
        ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
      }
      const segs = this.lines(d, a, b);
      if (d.kind === 'fibonacci') {
        segs.forEach((s, i) => {
          const { r, color: c } = FIB_LEVELS[i];
          if (i) {
            ctx.fillStyle = rgba(c, 0.06);
            ctx.fillRect(s.p.x, Math.min(s.p.y, segs[i - 1].p.y), s.q.x - s.p.x, Math.abs(s.p.y - segs[i - 1].p.y));
          }
          ctx.strokeStyle = c;
          this.stroke(ctx, s);
          ctx.fillStyle = c;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`${(r * 100).toFixed(1).replace('.0', '')}%  ${money(d.b.p + (d.a.p - d.b.p) * r)}`, Math.max(4, s.p.x + 4), s.p.y - 2);
        });
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = rgba(color, 0.7);
        this.stroke(ctx, { p: a, q: b });
      } else if (d.kind === 'measure') {
        ctx.lineWidth = 1;
        segs.forEach((s) => this.stroke(ctx, s));
      } else segs.forEach((s) => this.stroke(ctx, s));
      ctx.setLineDash([]);

      if (d.kind === 'measure') this.tag(ctx, this.change(d), (a.x + b.x) / 2 - 55, up ? Math.min(a.y, b.y) - 43 : Math.max(a.y, b.y) + 6, color);
      else if (active && (d.kind === 'trendline' || d.kind === 'rectangle')) this.tag(ctx, this.change(d), Math.min(w - 130, Math.max(a.x, b.x) + 12), b.y + 10, color);

      if (active || d.id === this.hovered) {
        for (const g of this.handles(d, a, b)) {
          ctx.beginPath();
          ctx.arc(g.x, g.y, active ? 5 : 4, 0, Math.PI * 2);
          ctx.fillStyle = d.locked ? color : this.light ? '#ffffff' : '#0f131a';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = color;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }
  private stroke(ctx: CanvasRenderingContext2D, { p, q }: Seg) {
    // straight lines sit on whole pixels, or they look blurred
    const snap = (v: number, other: number) => (Math.abs(v - other) < 0.01 ? Math.round(v) + 0.5 : v);
    ctx.beginPath();
    ctx.moveTo(snap(p.x, q.x), snap(p.y, q.y));
    ctx.lineTo(snap(q.x, p.x), snap(q.y, p.y));
    ctx.stroke();
  }
}
