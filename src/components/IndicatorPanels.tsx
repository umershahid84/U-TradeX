import React, { useEffect, useRef, useState } from 'react';
import { createChart, IChartApi, ISeriesApi, MouseEventParams, Time, HistogramSeries, LineSeries } from 'lightweight-charts';
import { ChartData } from '../types';
import { etTimeOptions } from '../utils/chartTime';
import { ChartTheme, THEME_COLORS } from '../utils/chartStyle';
import { calculateRSISeries, calculateMACDSeries } from '../utils/indicators';
import './IndicatorPanels.css';

interface IndicatorPanelsProps {
  data: ChartData[];
  showVolume: boolean;
  showRSI: boolean;
  showMACD: boolean;
  theme?: ChartTheme;
  /** The price chart: the panels show the same candles and follow its crosshair */
  main: IChartApi | null;
}

// shorter than the price chart so that keeps the height; a panel can also be folded to its title bar
const PANEL_H = 84;
type PanelId = 'volume' | 'rsi' | 'macd';
type Line = ISeriesApi<'Line'>;
type Bars = ISeriesApi<'Histogram'>;

const UP = '#26a69a', DOWN = '#ef5350';
const at = (d: ChartData) => (d.time / 1000) as Time;
/** A candle without a value yet still takes its place, so the panel lines up with the price chart */
const points = (data: ChartData[], values: number[], color?: (v: number, i: number) => string) =>
  data.map((d, i) => (Number.isFinite(values[i]) ? { time: at(d), value: values[i], ...(color ? { color: color(values[i], i) } : {}) } : { time: at(d) }));

/** Adds a panel's series once, and returns what fills them. The first series carries the crosshair. */
type Setup = (chart: IChartApi) => { first: Line | Bars; fill: (data: ChartData[]) => void };

const SETUP: Record<PanelId, Setup> = {
  volume: (chart) => {
    const bars = chart.addSeries(HistogramSeries, { color: UP, priceFormat: { type: 'volume' } });
    return { first: bars, fill: (data) => bars.setData(points(data, data.map((d) => d.volume), (_, i) => (i > 0 && data[i].close < data[i - 1].close ? DOWN : UP))) };
  },
  rsi: (chart) => {
    const rsi = chart.addSeries(LineSeries, { color: '#2196F3', lineWidth: 2, title: 'RSI' });
    for (const [price, color] of [[70, DOWN], [30, UP]] as const) rsi.createPriceLine({ price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' });
    // keep 30 and 70 in view
    rsi.applyOptions({
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } | null } | null) => {
        const r = original()?.priceRange;
        return { priceRange: { minValue: Math.min(25, r?.minValue ?? 25), maxValue: Math.max(75, r?.maxValue ?? 75) } };
      },
    });
    return { first: rsi, fill: (data) => rsi.setData(points(data, data.length < 15 ? [] : calculateRSISeries(data.map((d) => d.close), 14))) };
  },
  macd: (chart) => {
    const bars = chart.addSeries(HistogramSeries, { color: UP });
    const macd = chart.addSeries(LineSeries, { color: '#2196F3', lineWidth: 2, title: 'MACD' });
    const signal = chart.addSeries(LineSeries, { color: '#FF9800', lineWidth: 2, title: 'Signal' });
    return {
      first: bars,
      fill: (data) => {
        const m = data.length < 26 ? { macd: [], signal: [] } : calculateMACDSeries(data.map((d) => d.close));
        bars.setData(points(data, m.macd.map((v, i) => v - m.signal[i]), (v) => (v >= 0 ? UP : DOWN)));
        macd.setData(points(data, m.macd));
        signal.setData(points(data, m.signal));
      },
    };
  },
};

/** One small chart under the price chart. It is made once and then only fed, so it does not flicker with every price. */
const Panel: React.FC<{ id: PanelId; data: ChartData[]; theme: ChartTheme; main: IChartApi | null }> = ({ id, data, theme, main }) => {
  const host = useRef<HTMLDivElement>(null);
  const feed = useRef<(data: ChartData[]) => void>(() => undefined);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => {
    if (!host.current || !main) return;
    const pal = THEME_COLORS[theme];
    const chart = createChart(host.current, {
      layout: {
        attributionLogo: false, // the main chart above carries it
        background: { color: pal.bg },
        textColor: pal.text,
      },
      grid: { vertLines: { color: pal.grid }, horzLines: { color: pal.grid } },
      width: host.current.clientWidth,
      height: PANEL_H,
      localization: etTimeOptions.localization,
      timeScale: { tickMarkFormatter: etTimeOptions.timeScale.tickMarkFormatter, timeVisible: true, secondsVisible: false, borderColor: pal.border },
      rightPriceScale: { borderColor: pal.border, scaleMargins: { top: 0.1, bottom: id === 'volume' ? 0 : 0.1 } },
      // moved by the price chart, never on its own
      handleScroll: false,
      handleScale: false,
      crosshair: { mode: 0, horzLine: { visible: false, labelVisible: false }, vertLine: { color: '#7d8aa0', width: 1, style: 2, labelVisible: false } },
    });
    const { first, fill } = SETUP[id](chart);

    let frame = 0;
    let gone = false;
    let time: Time | null = null;
    const cross = () => {
      if (gone) return;
      try {
        if (time !== null) chart.setCrosshairPosition(0, time, first);
        else chart.clearCrosshairPosition();
      } catch { /* no candles yet */ }
    };
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (gone) return;
        try {
          const range = main.timeScale().getVisibleLogicalRange();
          const axis = main.priceScale('right').width();
          const width = main.timeScale().width() + axis;
          if (!range || width <= axis) return;
          chart.applyOptions({ width, rightPriceScale: { minimumWidth: axis } });
          chart.timeScale().setVisibleLogicalRange(range);
        } catch { return; }
        // a new range is applied in the next frame, and the cross is placed by it
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(cross); });
      });
    };
    const move = (p: MouseEventParams<Time>) => { time = p.point ? p.time ?? null : null; cross(); };
    feed.current = (bars) => { fill(bars); follow(); };
    feed.current(dataRef.current);
    main.timeScale().subscribeVisibleLogicalRangeChange(follow);
    main.timeScale().subscribeSizeChange(follow);
    main.subscribeCrosshairMove(move);
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      feed.current = () => undefined;
      try {
        main.timeScale().unsubscribeVisibleLogicalRangeChange(follow);
        main.timeScale().unsubscribeSizeChange(follow);
        main.unsubscribeCrosshairMove(move);
      } catch { /* the price chart went first */ }
      chart.remove();
    };
  }, [id, main, theme]);

  useEffect(() => feed.current(data), [data]);

  return <div ref={host} className="panel-chart" />;
};

const loadFolded = (): Record<PanelId, boolean> => {
  try {
    const v = JSON.parse(localStorage.getItem('panelsFolded') ?? '{}');
    return { volume: !!v.volume, rsi: !!v.rsi, macd: !!v.macd };
  } catch {
    return { volume: false, rsi: false, macd: false };
  }
};

export const IndicatorPanels: React.FC<IndicatorPanelsProps> = ({ data, showVolume, showRSI, showMACD, theme = 'dark', main }) => {
  const [folded, setFolded] = useState<Record<PanelId, boolean>>(loadFolded);
  const toggleFold = (id: PanelId) =>
    setFolded((f) => {
      const next = { ...f, [id]: !f[id] };
      try {
        localStorage.setItem('panelsFolded', JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  const panels: { id: PanelId; title: string; show: boolean }[] = [
    { id: 'volume', title: 'Volume', show: showVolume },
    { id: 'rsi', title: 'RSI (14)', show: showRSI },
    { id: 'macd', title: 'MACD (12, 26, 9)', show: showMACD },
  ];
  return (
    <div className="indicator-panels">
      {panels.filter((p) => p.show).map(({ id, title }) => (
        <div key={id} className="panel-container">
          <button type="button" className="panel-header" aria-expanded={!folded[id]} onClick={() => toggleFold(id)} title="Click to fold or unfold">
            <i>{folded[id] ? '▸' : '▾'}</i> {title}
          </button>
          {!folded[id] && <Panel id={id} data={data} theme={theme} main={main} />}
        </div>
      ))}
    </div>
  );
};
