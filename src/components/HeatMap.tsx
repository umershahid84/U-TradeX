import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RealMarketDataService, ScanRow, type DataSource, sourceLabel } from '../services/realMarketData';
import data from '../utils/sectors.json';
import { STOCK_RANGE, byMove, heatPct as pct, renderHeatMapCard, type HeatMapCardData, type HeatSector as Sector, type HeatStock as Stock } from '../utils/heatMapCard';
import { treemap } from '../utils/treemap';
import { CardDialog, type CardTheme } from './CardDialog';
import './HeatMap.css';

interface Props { onSelect: (symbol: string) => void }

const SECTORS = Object.entries(data.sectors as unknown as Record<string, [string, number][]>);
const ALL = SECTORS.flatMap(([, l]) => l.map(([s]) => s));
const SHORT: Record<string, string> = {
  'Information Technology': 'Technology', 'Communication Services': 'Communication', 'Consumer Discretionary': 'Consumer cyclical',
  'Consumer Staples': 'Consumer staples', 'Health Care': 'Health care', 'Real Estate': 'Real estate',
};
const short = (s: string) => SHORT[s] ?? s;

// OpenD, Schwab and Yahoo each limit how often they may be asked
const refreshMs = (source: DataSource | undefined) => (source === 'yahoo' ? 60_000 : window.matchMedia('(max-width: 900px)').matches ? 30_000 : 20_000);
const SECTOR_RANGE = 2;

const tone = (n: number | null) => (n === null || n === 0 ? '' : n > 0 ? 'up' : 'down');
const fill = (n: number | null, range: number) => {
  if (n === null) return 'var(--hm-none)';
  return `color-mix(in oklab, var(${n >= 0 ? '--hm-up' : '--hm-down'}) ${Math.round(Math.min(1, Math.abs(n) / range) * 100)}%, var(--hm-flat))`;
};

/** Every S&P 500 company as a tile: sized by company size, grouped by sector, coloured by its move. Fed by the same live quotes as the scanner. */
export const HeatMap: React.FC<Props> = ({ onSelect }) => {
  const [rows, setRows] = useState<Map<string, ScanRow>>(new Map());
  const [source, setSource] = useState<DataSource>();
  const [updatedAt, setUpdatedAt] = useState(0);
  const [error, setError] = useState('');
  const [full, setFull] = useState(false);
  const [list, setList] = useState(false);
  const [ext, setExt] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const [card, setCard] = useState<HeatMapCardData | null>(null);
  const [tip, setTip] = useState<{ s: Stock; x: number; y: number } | null>(null);

  useEffect(() => {
    let live = true;
    let timer = 0;
    let busy = false;
    const load = async () => {
      window.clearTimeout(timer);
      if (busy) return;
      busy = true;
      let src: DataSource | undefined;
      try {
        const r = await RealMarketDataService.getInstance().getScan(ALL);
        if (!live) return;
        src = r.source;
        setRows(new Map(r.rows.map((x) => [x.symbol, x])));
        setSource(r.source);
        setUpdatedAt(Date.now());
        setError('');
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      } finally {
        busy = false;
        // nothing is asked for while the page is in the background
        if (live && !document.hidden) timer = window.setTimeout(() => void load(), refreshMs(src));
      }
    };
    const back = () => { if (!document.hidden) void load(); };
    void load();
    document.addEventListener('visibilitychange', back);
    return () => { live = false; window.clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, []);

  useEffect(() => {
    if (!full) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [full]);

  const session = rows.get('AAPL')?.session ?? '';
  const regular = !session || /^regular$/i.test(session);
  // outside the regular session the feed also has the move since the close
  const hasExt = useMemo(() => !regular && ALL.some((s) => rows.get(s)?.gapPct != null), [rows, regular]);
  const useExt = ext && hasExt;

  const sectors = useMemo<Sector[]>(() => SECTORS.map(([name, l]) => {
    const stocks = l.map(([symbol, size]): Stock => {
      const r = rows.get(symbol);
      return { symbol, size, name: r?.name ?? '', price: r ? (useExt ? r.price : r.prevClose !== null && r.dayPct !== null ? r.prevClose * (1 + r.dayPct / 100) : r.price) : null, change: (useExt ? r?.gapPct : r?.dayPct) ?? null };
    });
    const known = stocks.filter((s) => s.change !== null);
    const weight = known.reduce((a, s) => a + s.size, 0);
    return {
      name, stocks, size: stocks.reduce((a, s) => a + s.size, 0),
      change: weight ? known.reduce((a, s) => a + s.change! * s.size, 0) / weight : null,
      up: known.filter((s) => s.change! > 0).length, down: known.filter((s) => s.change! < 0).length,
    };
  }).sort((a, b) => b.size - a.size), [rows, useExt]);

  // the size of the map on the screen decides how much detail fits
  const [size, setSize] = useState({ w: 0, h: 0 });
  const watcher = useRef<ResizeObserver | null>(null);
  const mapRef = useCallback((el: HTMLDivElement | null) => {
    watcher.current?.disconnect();
    if (!el) return;
    watcher.current = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    watcher.current.observe(el);
  }, []);
  const narrow = size.w < 620;
  const sector = zoom ? sectors.find((s) => s.name === zoom) : undefined;

  const shown = sector ? [sector] : sectors;
  const missing = shown.reduce((a, s) => a + s.stocks.filter((x) => x.change === null).length, 0);
  const up = shown.reduce((a, s) => a + s.up, 0), down = shown.reduce((a, s) => a + s.down, 0);

  const makeCard = () => {
    setTip(null);
    setCard({
      sectors: shown.map((s) => ({ ...s, name: short(s.name) })), one: !!sector, list,
      source: `${source === 'yahoo' ? 'Delayed' : 'Live'}, ${sourceLabel(source!)}`, move: useExt ? 'Since close' : '', at: updatedAt,
    });
  };
  const drawCard = useCallback((theme: CardTheme) => renderHeatMapCard(card!, { theme }), [card]);
  const closeCard = useCallback(() => setCard(null), []);

  const pick = (s: string) => { setTip(null); setFull(false); onSelect(s); };
  const stockTile = (s: Stock, b: { x: number; y: number; w: number; h: number }) => {
    const fs = Math.min(26, b.w / (s.symbol.length * 0.72 + 0.6), b.h / 1.5);
    const small = Math.min(14, fs * 0.62 < 9 ? 9 : fs * 0.62, b.w / 4.6);
    const two = b.h > fs * 2.3 && small >= 8;
    return (
      <button key={s.symbol} type="button" tabIndex={-1} className="hm-tile" style={{ left: b.x, top: b.y, width: b.w, height: b.h, background: fill(s.change, STOCK_RANGE) }}
        aria-label={`${s.symbol} ${pct(s.change)}`} onClick={() => pick(s.symbol)}
        onPointerMove={(e) => e.pointerType === 'mouse' && setTip({ s, x: e.clientX, y: e.clientY })} onPointerLeave={() => setTip(null)}>
        {fs >= 8 && <b style={{ fontSize: fs }}>{s.symbol}</b>}
        {fs >= 8 && two && <span style={{ fontSize: small }}>{pct(s.change)}</span>}
      </button>
    );
  };

  const map = () => {
    if (!size.w || !size.h) return null;
    const area = { x: 0, y: 0, w: size.w, h: size.h };
    if (sector) {
      const boxes = treemap(sector.stocks.map((s) => s.size), area);
      return sector.stocks.map((s, i) => stockTile(s, boxes[i]));
    }
    const boxes = treemap(sectors.map((s) => s.size), area);
    if (narrow) {
      return sectors.map((s, i) => {
        const b = boxes[i];
        const flat = b.h < 40;
        return (
          <button key={s.name} type="button" className={`hm-tile hm-sector ${flat ? 'flat' : ''}`} style={{ left: b.x, top: b.y, width: b.w, height: b.h, background: fill(s.change, SECTOR_RANGE) }} onClick={() => setZoom(s.name)} aria-label={`${s.name} ${pct(s.change)}, show its companies`}>
            <b style={{ fontSize: Math.max(9, Math.min(15, b.w / (flat ? 13 : 8.8))) }}>{short(s.name)}</b>
            <span style={{ fontSize: Math.min(14, b.w / (flat ? 8 : 4.6)) }}>{pct(s.change)}</span>
            {b.h > 78 && b.w > 96 && <small>{s.up} up · {s.down} down</small>}
          </button>
        );
      });
    }
    return sectors.map((s, i) => {
      const b = boxes[i];
      const inner = treemap(s.stocks.map((x) => x.size), { x: b.x + 1, y: b.y + 20, w: b.w - 2, h: b.h - 21 });
      return (
        <React.Fragment key={s.name}>
          <button type="button" className="hm-head" style={{ left: b.x + 1, top: b.y, width: b.w - 2 }} onClick={() => setZoom(s.name)} title={`${s.name}: ${pct(s.change)}, ${s.up} up, ${s.down} down. Click to enlarge`}>
            <b>{short(s.name)}</b> <span className={tone(s.change)}>{pct(s.change)}</span>
          </button>
          {s.stocks.map((x, k) => stockTile(x, inner[k]))}
        </React.Fragment>
      );
    });
  };

  const table = (
    <div className="hm-list">
      {sector
        ? byMove(sector.stocks).map((s) => (
          <button key={s.symbol} type="button" onClick={() => pick(s.symbol)}><b>{s.symbol}</b><small>{s.name}</small><span>{s.price === null ? '' : s.price.toFixed(2)}</span><span className={tone(s.change)}>{pct(s.change)}</span></button>
        ))
        : byMove(sectors).map((s) => (
          <button key={s.name} type="button" onClick={() => setZoom(s.name)}><b>{short(s.name)}</b><small>{s.up} up · {s.down} down</small><span /><span className={tone(s.change)}>{pct(s.change)}</span></button>
        ))}
    </div>
  );

  const range = narrow && !sector ? SECTOR_RANGE : STOCK_RANGE;
  const body = (
    <div className={`hm ${full ? 'hm-full' : ''}`} role={full ? 'dialog' : undefined} aria-label={full ? 'Sector heat map' : undefined}>
      <div className="hm-bar">
        {sector
          ? <><button type="button" onClick={() => setZoom(null)}>◂ All<span className="hm-word"> sectors</span></button><h3>{short(sector.name)} <span className={tone(sector.change)}>{pct(sector.change)}</span></h3></>
          : <h3>Sector heat map</h3>}
        <span className="hm-grow" />
        {hasExt && (
          <div className="hm-seg" role="group" aria-label="Which move">
            <button type="button" aria-pressed={!useExt} onClick={() => setExt(false)}>Day</button>
            <button type="button" aria-pressed={useExt} onClick={() => setExt(true)}>Since close</button>
          </div>
        )}
        <div className="hm-seg" role="group" aria-label="Map or list">
          <button type="button" aria-pressed={!list} onClick={() => setList(false)}>Map</button>
          <button type="button" aria-pressed={list} onClick={() => setList(true)}>List</button>
        </div>
        {full && !!updatedAt && <button type="button" onClick={makeCard} aria-label="Copy or download" title="Copy or download this view as an image">⬇<span className="hm-word"> Copy / Download</span></button>}
        <button type="button" aria-label={full ? 'Close full screen' : 'Full screen'} title={full ? 'Close (Esc)' : 'Full screen'} onClick={() => { setTip(null); setFull((v) => !v); }}>{full ? '✕' : '⛶'}<span className="hm-word"> {full ? 'Close' : 'Full screen'}</span></button>
      </div>
      <div className="hm-status">
        {updatedAt ? <>{up} up · {down} down · {source === 'yahoo' ? 'Delayed' : 'Live'}, {sourceLabel(source!)} · {new Date(updatedAt).toLocaleTimeString()}{missing > 0 && ` · ${missing} without a price`}</> : !error && 'Loading 500 companies…'}
      </div>
      {error && <div className="hm-error" role="alert">{updatedAt ? 'Not updating' : 'No prices'}: {error}</div>}
      {!!updatedAt && (list ? table : <div className="hm-map" ref={mapRef}>{map()}</div>)}
      {!!updatedAt && !list && (
        <div className="hm-legend">
          <span>-{range}%</span><i style={{ background: 'linear-gradient(90deg in oklab, var(--hm-down), var(--hm-flat), var(--hm-up))' }} /><span>+{range}%</span>
          <small>S&amp;P 500 companies, sized by company size ({data.asOf}). A sector's move is the average of its companies, weighted by size.</small>
        </div>
      )}
      {card && <CardDialog title={card.one ? `${card.sectors[0].name} heat map` : 'Sector heat map'} fileName={`heat-map${card.one ? `-${card.sectors[0].name.toLowerCase().replace(/[^a-z]+/g, '-')}` : ''}`} render={drawCard} onClose={closeCard} />}
      {tip && <div className="hm-tip" style={{ left: Math.min(tip.x + 14, window.innerWidth - 230), top: Math.min(tip.y + 14, window.innerHeight - 90) }}>
        <b>{tip.s.symbol}</b> <span className={tone(tip.s.change)}>{pct(tip.s.change)}</span>
        <small>{tip.s.name}</small>{tip.s.price !== null && <small>${tip.s.price.toFixed(2)}</small>}
      </div>}
    </div>
  );
  return full ? createPortal(body, document.body) : body;
};
