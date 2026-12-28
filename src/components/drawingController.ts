// Mouse, touch and keyboard for the chart drawings: making them (click twice, or press and drag), picking them up, moving and resizing
// them, undo and redo. It listens before the chart does and only takes the presses that belong to a drawing.
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import { Anchor, Drawing, DrawingTool, DrawStyle, loadDrawings, newDrawingId, rememberStyle, roundPrice, saveDrawings, styleFor } from '../utils/drawings';
import { Part, UserDrawingsPrimitive } from '../plugins/userDrawings';
import { ChartData } from '../types';

export interface DrawingUi { tool: DrawingTool; selected: Drawing | null; drafting: boolean; magnet: boolean }

const MAGNET_KEY = 'drawMagnet';
const loadMagnet = () => { try { return localStorage.getItem(MAGNET_KEY) !== '0'; } catch { return true; } };
const typing = (e: Event) => !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]');

export class DrawingController {
  readonly layer = new UserDrawingsPrimitive();
  private list: Drawing[];
  private bars: ChartData[] = [];
  private tool: DrawingTool = 'none';
  private draft: Drawing | null = null;
  private selected: string | null = null;
  private hovered: string | null = null;
  private magnet = loadMagnet();
  private past: Drawing[][] = [];
  private future: Drawing[][] = [];
  private press: { x: number; y: number; moved: boolean; mode: 'draw' | 'move' | 'empty'; fresh?: boolean; part?: Part; from?: Drawing; before?: Drawing[] } | null = null;
  private off: (() => void)[] = [];

  constructor(
    private el: HTMLElement,
    private chart: IChartApi,
    series: ISeriesApi<'Candlestick'>,
    private symbol: string,
    private onUi: (ui: DrawingUi) => void,
    /** True while the next press belongs to something else (placing an alert) */
    private busy: () => boolean,
  ) {
    this.list = loadDrawings(symbol);
    series.attachPrimitive(this.layer);
    const on = (target: EventTarget, type: string, fn: (e: never) => void, options?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, options);
      this.off.push(() => target.removeEventListener(type, fn as EventListener, options));
    };
    on(el, 'mousedown', this.down, { capture: true });
    on(el, 'touchstart', this.down, { capture: true, passive: false });
    on(window, 'mousemove', this.move);
    on(window, 'touchmove', this.move, { passive: false });
    on(window, 'mouseup', this.up);
    on(window, 'touchend', this.up);
    on(window, 'touchcancel', this.up);
    on(window, 'keydown', this.key, { capture: true });
    this.sync();
  }

  destroy() { this.off.forEach((f) => f()); }

  setBars(bars: ChartData[]) { this.bars = bars; this.layer.setBars(bars); }

  private find = (id: string | null) => this.list.find((d) => d.id === id) ?? null;
  private paint() {
    this.layer.show(this.list, this.draft, this.selected, this.hovered);
    this.el.classList.toggle('draw-tool', this.tool !== 'none');
  }
  private sync() {
    this.paint();
    this.onUi({ tool: this.tool, selected: this.find(this.selected), drafting: !!this.draft, magnet: this.magnet });
  }
  private commit(next: Drawing[], before = this.list) {
    this.past = [...this.past.slice(-49), before];
    this.future = [];
    this.list = next;
    saveDrawings(this.symbol, next);
  }

  // ---- used by the buttons ----
  setTool(tool: DrawingTool) {
    this.tool = tool !== 'none' && tool === this.tool ? 'none' : tool;
    this.draft = null;
    this.press = null;
    this.selected = null;
    this.hovered = null;
    this.sync();
  }
  toggleMagnet() {
    this.magnet = !this.magnet;
    try { localStorage.setItem(MAGNET_KEY, this.magnet ? '1' : '0'); } catch { /* storage unavailable */ }
    this.sync();
  }
  undo() {
    if (this.draft) { this.draft = null; this.press = null; this.sync(); return; }
    const last = this.past.pop();
    if (!last) return;
    this.future.push(this.list);
    this.restore(last);
  }
  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.list);
    this.restore(next);
  }
  private restore(list: Drawing[]) {
    this.list = list;
    this.press = null;
    if (!this.find(this.selected)) this.selected = null;
    this.hovered = null;
    saveDrawings(this.symbol, list);
    this.sync();
  }
  clear() {
    this.tool = 'none';
    this.draft = null;
    this.selected = null;
    this.hovered = null;
    if (this.list.length) this.commit([]);
    this.sync();
  }
  select(id: string | null) { this.selected = id; this.sync(); }
  remove(id: string | null = this.selected) {
    if (!this.find(id)) return;
    this.commit(this.list.filter((d) => d.id !== id));
    if (this.selected === id) this.selected = null;
    this.hovered = null;
    this.press = null;
    this.sync();
  }
  duplicate(id: string | null = this.selected) {
    const d = this.find(id);
    if (!d) return;
    const copy = { ...this.shifted(d, d.kind === 'horizontal' ? 0 : 5, d.kind === 'vertical' ? 0 : 18), id: newDrawingId(), locked: false };
    this.commit([...this.list, copy]);
    this.selected = copy.id;
    this.sync();
  }
  update(id: string, patch: Partial<Drawing>) {
    const d = this.find(id);
    if (!d) return;
    const next = { ...d, ...patch };
    this.commit(this.list.map((x) => (x.id === id ? next : x)));
    if ('color' in patch || 'width' in patch || 'line' in patch || 'extend' in patch) rememberStyle(d.kind, next as DrawStyle);
    this.sync();
  }
  /** The drawing under a point on the screen, for the right-click menu */
  at(clientX: number, clientY: number): Drawing | null {
    const p = this.local(clientX, clientY);
    return p.inside ? this.find(this.layer.hit(p.x, p.y, 7)?.id ?? null) : null;
  }

  // ---- pointer ----
  private local(clientX: number, clientY: number) {
    const r = this.el.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    const w = this.chart.timeScale().width(), h = this.chart.panes()[0]?.getHeight() ?? r.height;
    return { x, y, inside: x >= 0 && x <= w && y >= 0 && y <= h, cx: Math.max(0, Math.min(w, x)), cy: Math.max(0, Math.min(h - 1, y)) };
  }
  private client(e: MouseEvent | TouchEvent) { return 'touches' in e ? e.touches[0] ?? e.changedTouches[0] : e; }

  /** The point under the pointer, pulled to a candle's open, high, low or close when it is close to one (Ctrl turns that round) */
  private anchor(x: number, y: number, invert: boolean): Anchor | null {
    const i = this.layer.indexAt(x);
    let p = this.layer.priceAt(y);
    if (i === null || p === null) return null;
    const bar = this.bars[i];
    if (bar && this.magnet !== invert) {
      let best = 13;
      for (const v of [bar.open, bar.high, bar.low, bar.close]) {
        const vy = this.layer.yOf(v);
        if (vy !== null && Math.abs(vy - y) < best) { best = Math.abs(vy - y); p = v; }
      }
    }
    return { t: this.layer.map.timeOf(i), p: roundPrice(p) };
  }
  private shifted(d: Drawing, bars: number, dy: number): Drawing {
    const go = (a: Anchor): Anchor => {
      const y = this.layer.yOf(a.p);
      const p = dy && y !== null ? this.layer.priceAt(y + dy) : null;
      return { t: bars ? this.layer.map.timeOf(this.layer.map.indexOf(a.t) + bars) : a.t, p: p === null ? a.p : roundPrice(p) };
    };
    return { ...d, a: go(d.a), b: go(d.b) };
  }

  private take(e: MouseEvent | TouchEvent) {
    e.stopImmediatePropagation();
    if (e.cancelable) e.preventDefault();
    // preventDefault keeps the focus where it was: a price box being typed in must still finish
    (document.activeElement as HTMLElement | null)?.blur?.();
  }

  private down = (e: MouseEvent | TouchEvent) => {
    if (this.busy()) return;
    if ('touches' in e && e.touches.length > 1) { this.press = null; return; } // pinch: the chart's
    if ('button' in e && e.button !== 0) return;
    const c = this.client(e);
    const p = this.local(c.clientX, c.clientY);
    if (!p.inside) return;
    // the measurement is only for looking at: the next press clears it
    if (this.draft?.kind === 'measure' && this.tool === 'none') { this.draft = null; this.sync(); }

    if (this.tool !== 'none') {
      const at = this.anchor(p.x, p.y, 'ctrlKey' in e && e.ctrlKey);
      this.take(e);
      if (!at) return;
      const fresh = !this.draft;
      if (fresh) this.draft = { id: 'draft', kind: this.tool, a: at, b: at, ...(this.tool === 'measure' ? { color: '#2f80ff', width: 1, line: 0, extend: 0 } : styleFor(this.tool)) };
      else this.aim(at, 'shiftKey' in e && e.shiftKey);
      this.press = { x: p.x, y: p.y, moved: false, mode: 'draw', fresh };
      this.sync();
      return;
    }
    const hit = this.layer.hit(p.x, p.y, 'touches' in e ? 15 : 6);
    if (!hit || !this.find(hit.id)) {
      this.press = { x: p.x, y: p.y, moved: false, mode: 'empty' };
      return;
    }
    this.take(e);
    const d = this.find(hit.id)!; // looked up now: a price typed in the bar is only saved when the box loses the focus
    this.selected = d.id;
    this.press = { x: p.x, y: p.y, moved: false, mode: 'move', part: hit.part, from: d, before: this.list };
    this.sync();
  };

  private aim(at: Anchor, level: boolean) {
    if (!this.draft) return;
    const one = this.draft.kind === 'horizontal' || this.draft.kind === 'vertical';
    this.draft = one ? { ...this.draft, a: at, b: at } : { ...this.draft, b: level && this.draft.kind === 'trendline' ? { t: at.t, p: this.draft.a.p } : at };
  }

  private move = (e: MouseEvent | TouchEvent) => {
    const c = this.client(e);
    if (!c) return;
    const p = this.local(c.clientX, c.clientY);
    const ctrl = 'ctrlKey' in e && e.ctrlKey, shift = 'shiftKey' in e && e.shiftKey;
    const press = this.press;
    if (press && !press.moved && Math.hypot(p.x - press.x, p.y - press.y) > 4) press.moved = true;

    if (this.draft && this.tool !== 'none') {
      if (press && e.cancelable) e.preventDefault();
      const at = this.anchor(p.cx, p.cy, ctrl);
      if (at) { this.aim(at, shift); this.paint(); }
      return;
    }
    if (press?.mode === 'move' && press.from) {
      if (e.cancelable) e.preventDefault();
      if (!press.moved || press.from.locked) return;
      this.el.classList.add('draw-drag');
      const next = this.dragged(press.from, press.part!, press, p, ctrl, shift);
      if (next) { this.list = this.list.map((d) => (d.id === next.id ? next : d)); this.paint(); }
      return;
    }
    if (press || 'touches' in e) return;
    // just looking: show what can be picked up
    const over = p.inside && this.el.contains(e.target as Node);
    const hit = over && this.tool === 'none' && !this.busy() ? this.layer.hit(p.x, p.y, 6) : null;
    this.el.classList.toggle('plot-cursor', over);
    this.el.classList.toggle('draw-hover', !!hit && hit.part === 'body');
    this.el.classList.toggle('draw-handle', !!hit && hit.part !== 'body');
    if ((hit?.id ?? null) !== this.hovered) { this.hovered = hit?.id ?? null; this.paint(); }
  };

  private dragged(d: Drawing, part: Part, from: { x: number; y: number }, p: { x: number; y: number; cx: number; cy: number }, ctrl: boolean, shift: boolean): Drawing | null {
    if (part === 'body') {
      if (d.kind === 'horizontal') {
        const at = this.anchor(p.cx, p.cy, ctrl);
        return at && { ...d, a: { ...d.a, p: at.p }, b: { ...d.b, p: at.p } };
      }
      const i0 = this.layer.indexAt(from.x), i1 = this.layer.indexAt(p.x);
      if (i0 === null || i1 === null) return null;
      return this.shifted(d, i1 - i0, d.kind === 'vertical' ? 0 : p.y - from.y);
    }
    const at = this.anchor(p.cx, p.cy, ctrl);
    if (!at) return null;
    if (d.kind === 'trendline' && shift) at.p = part === 'a' ? d.b.p : d.a.p;
    switch (part) {
      case 'a': return { ...d, a: at };
      case 'b': return { ...d, b: at };
      case 'c': return { ...d, a: { ...d.a, t: at.t }, b: { ...d.b, p: at.p } };
      default: return { ...d, a: { ...d.a, p: at.p }, b: { ...d.b, t: at.t } };
    }
  }

  private up = () => {
    const press = this.press;
    if (!press) return;
    this.press = null;
    this.el.classList.remove('draw-drag');
    if (press.mode === 'draw' && this.draft) {
      const d = this.draft;
      const one = d.kind === 'horizontal' || d.kind === 'vertical';
      // the first of two clicks: wait for the second. A press-and-drag, or the second click, finishes it.
      if (!one && press.fresh && !press.moved) return;
      // both ends in one place is not a drawing: keep waiting for the other end
      if (!one && d.a.t === d.b.t && d.a.p === d.b.p) { this.sync(); return; }
      this.tool = 'none';
      if (d.kind !== 'measure') {
        const made = { ...d, id: newDrawingId() };
        this.draft = null;
        this.commit([...this.list, made]);
        this.selected = made.id;
      }
      this.sync();
    } else if (press.mode === 'move') {
      const now = this.find(press.from!.id);
      if (now && press.moved && JSON.stringify(now) !== JSON.stringify(press.from)) this.commit(this.list, press.before);
      this.sync();
    } else if (press.mode === 'empty' && !press.moved && this.selected) {
      this.selected = null;
      this.sync();
    }
  };

  private key = (e: KeyboardEvent) => {
    if (typing(e)) return;
    const eat = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') {
      if (this.press?.mode === 'move' && this.press.before) this.list = this.press.before; // put it back where it was
      else if (this.tool === 'none' && !this.draft && !this.selected) return;
      eat();
      if (this.tool === 'none' && !this.draft) this.selected = null;
      this.tool = 'none';
      this.draft = null;
      this.press = null;
      this.el.classList.remove('draw-drag');
      this.sync();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) {
      eat();
      this.remove();
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
      if (e.shiftKey ? !this.future.length : !this.past.length && !this.draft) return;
      eat();
      if (e.shiftKey) this.redo(); else this.undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && this.future.length) {
      eat();
      this.redo();
    }
  };
}
