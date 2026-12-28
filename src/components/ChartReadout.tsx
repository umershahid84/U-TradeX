import React, { useEffect, useMemo, useState } from 'react';
import { IChartApi, MouseEventParams, Time } from 'lightweight-charts';
import { ChartData } from '../types';
import { etTimeFormatter } from '../utils/chartTime';
import './ChartReadout.css';

const volume = (v: number) => (v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : String(Math.round(v)));

/** Open, high, low, close, change and volume of the candle under the crosshair (the newest one when the pointer is elsewhere) */
export const ChartReadout: React.FC<{ chart: IChartApi | null; data: ChartData[] }> = ({ chart, data }) => {
  const [time, setTime] = useState<number | null>(null);
  useEffect(() => {
    if (!chart) return;
    const on = (p: MouseEventParams<Time>) => setTime(p.point && typeof p.time === 'number' ? p.time : null);
    chart.subscribeCrosshairMove(on);
    return () => { try { chart.unsubscribeCrosshairMove(on); } catch { /* the chart is gone */ } };
  }, [chart]);
  const index = useMemo(() => new Map(data.map((d, i) => [d.time / 1000, i])), [data]);
  const i = (time !== null ? index.get(time) : undefined) ?? data.length - 1;
  const d = data[i];
  if (!d) return <div className="chart-readout" />;
  const base = i > 0 ? data[i - 1].close : d.open;
  const change = d.close - base;
  const f = (n: number) => n.toFixed(Math.abs(d.close) < 1 ? 4 : 2);
  const tone = change >= 0 ? 'up' : 'down';
  return (
    <div className="chart-readout" title="The candle under the cursor. The change is from the close of the candle before it.">
      <span className="cr-time">{etTimeFormatter((d.time / 1000) as Time)}</span>
      {(['open', 'high', 'low', 'close'] as const).map((k) => <span key={k}>{k[0].toUpperCase()} <b className={tone}>{f(d[k])}</b></span>)}
      <b className={tone}>{change >= 0 ? '+' : '−'}{f(Math.abs(change))} ({change >= 0 ? '+' : '−'}{base ? Math.abs((change / base) * 100).toFixed(2) : '0.00'}%)</b>
      {d.volume > 0 && <span>Vol <b>{volume(d.volume)}</b></span>}
    </div>
  );
};
