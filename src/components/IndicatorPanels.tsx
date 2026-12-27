import React, { useEffect, useRef, useState } from 'react';
import {
  createChart,
  IChartApi,
  Time,
  HistogramData,
  LineData,
  HistogramSeries,
  LineSeries
} from 'lightweight-charts';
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
}

// Remove a chart exactly once. The effect cleanup and the next effect run can both try to remove
// the same chart; removing a disposed lightweight-charts instance throws and blanks the page.
const disposeChart = (ref: React.MutableRefObject<IChartApi | null>) => {
  const chart = ref.current;
  ref.current = null;
  if (!chart) return;
  try {
    chart.remove();
  } catch {
    /* already disposed */
  }
};

// shorter than before so the price chart keeps the height; a panel can also be folded to its title bar
const PANEL_H = 84;
type PanelId = 'volume' | 'rsi' | 'macd';

const loadFolded = (): Record<PanelId, boolean> => {
  try {
    const v = JSON.parse(localStorage.getItem('panelsFolded') ?? '{}');
    return { volume: !!v.volume, rsi: !!v.rsi, macd: !!v.macd };
  } catch {
    return { volume: false, rsi: false, macd: false };
  }
};

export const IndicatorPanels: React.FC<IndicatorPanelsProps> = ({
  data,
  showVolume,
  showRSI,
  showMACD,
  theme = 'dark',
}) => {
  const pal = THEME_COLORS[theme];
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
  const volumeContainerRef = useRef<HTMLDivElement>(null);
  const rsiContainerRef = useRef<HTMLDivElement>(null);
  const macdContainerRef = useRef<HTMLDivElement>(null);
  
  const volumeChartRef = useRef<IChartApi | null>(null);
  const rsiChartRef = useRef<IChartApi | null>(null);
  const macdChartRef = useRef<IChartApi | null>(null);

  // Volume Panel
  useEffect(() => {
    if (!showVolume || folded.volume || !volumeContainerRef.current || !data.length) {
      disposeChart(volumeChartRef);
      return;
    }

    try {
      // Create volume chart
      const chart = createChart(volumeContainerRef.current, {
        layout: {
          attributionLogo: false, // the main chart above carries it
          background: { color: pal.bg },
          textColor: pal.text,
        },
        grid: {
          vertLines: { color: pal.grid },
          horzLines: { color: pal.grid },
        },
        width: volumeContainerRef.current.clientWidth,
        height: PANEL_H,
        localization: etTimeOptions.localization,
        timeScale: {
          tickMarkFormatter: etTimeOptions.timeScale.tickMarkFormatter,
          timeVisible: true,
          secondsVisible: false,
          borderColor: pal.border,
        },
        rightPriceScale: {
          borderColor: pal.border,
        },
      });

      volumeChartRef.current = chart;

      const volumeSeries = chart.addSeries(HistogramSeries, {
        color: '#26a69a',
        priceFormat: {
          type: 'volume',
        },
      });

      const volumeData: HistogramData[] = data.map((d, i) => {
        const prevClose = i > 0 ? data[i - 1].close : d.close;
        const color = d.close >= prevClose ? '#26a69a' : '#ef5350';
        return {
          time: (d.time / 1000) as Time,
          value: d.volume,
          color,
        };
      });

      volumeSeries.setData(volumeData);
      chart.timeScale().fitContent();

      const handleResize = () => {
        if (volumeContainerRef.current && volumeChartRef.current) {
          volumeChartRef.current.applyOptions({
            width: volumeContainerRef.current.clientWidth,
          });
        }
      };

      window.addEventListener('resize', handleResize);

      return () => {
        window.removeEventListener('resize', handleResize);
        disposeChart(volumeChartRef);
      };
    } catch (error) {
      console.error('Error creating volume panel:', error);
      disposeChart(volumeChartRef);
    }
  }, [data, showVolume, folded.volume, theme]);

  // RSI Panel
  useEffect(() => {
    if (!showRSI || folded.rsi || !rsiContainerRef.current || !data.length || data.length < 15) {
      disposeChart(rsiChartRef);
      return;
    }

    try {
      // Create RSI chart
      const chart = createChart(rsiContainerRef.current, {
        layout: {
          attributionLogo: false, // the main chart above carries it
          background: { color: pal.bg },
          textColor: pal.text,
        },
        grid: {
          vertLines: { color: pal.grid },
          horzLines: { color: pal.grid },
        },
        width: rsiContainerRef.current.clientWidth,
        height: PANEL_H,
        localization: etTimeOptions.localization,
        timeScale: {
          tickMarkFormatter: etTimeOptions.timeScale.tickMarkFormatter,
          timeVisible: true,
          secondsVisible: false,
          borderColor: pal.border,
        },
        rightPriceScale: {
          borderColor: pal.border,
          scaleMargins: {
            top: 0.1,
            bottom: 0.1,
          },
        },
      });

      rsiChartRef.current = chart;

      // Calculate RSI values for each point
      const closes = data.map(d => d.close);
      const rsiValues = calculateRSISeries(closes, 14);

      const rsiSeries = chart.addSeries(LineSeries, {
        color: '#2196F3',
        lineWidth: 2,
        title: 'RSI',
      });

      const rsiData: LineData[] = rsiValues
        .map((value, i) => ({ time: (data[i].time / 1000) as Time, value }))
        .filter((p) => !isNaN(p.value));

      rsiSeries.setData(rsiData);

      // Add overbought/oversold lines
      const overboughtSeries = chart.addSeries(LineSeries, {
        color: '#ef5350',
        lineWidth: 1,
        lineStyle: 2, // Dashed
        priceLineVisible: false,
        lastValueVisible: false,
      });

      const oversoldSeries = chart.addSeries(LineSeries, {
        color: '#26a69a',
        lineWidth: 1,
        lineStyle: 2, // Dashed
        priceLineVisible: false,
        lastValueVisible: false,
      });

      const overboughtData: LineData[] = data.map(d => ({
        time: (d.time / 1000) as Time,
        value: 70,
      }));

      const oversoldData: LineData[] = data.map(d => ({
        time: (d.time / 1000) as Time,
        value: 30,
      }));

      overboughtSeries.setData(overboughtData);
      oversoldSeries.setData(oversoldData);

      chart.timeScale().fitContent();

      const handleResize = () => {
        if (rsiContainerRef.current && rsiChartRef.current) {
          rsiChartRef.current.applyOptions({
            width: rsiContainerRef.current.clientWidth,
          });
        }
      };

      window.addEventListener('resize', handleResize);

      return () => {
        window.removeEventListener('resize', handleResize);
        disposeChart(rsiChartRef);
      };
    } catch (error) {
      console.error('Error creating RSI panel:', error);
      disposeChart(rsiChartRef);
    }
  }, [data, showRSI, folded.rsi, theme]);

  // MACD Panel
  useEffect(() => {
    if (!showMACD || folded.macd || !macdContainerRef.current || !data.length || data.length < 26) {
      disposeChart(macdChartRef);
      return;
    }

    try {
      // Create MACD chart
      const chart = createChart(macdContainerRef.current, {
        layout: {
          attributionLogo: false, // the main chart above carries it
          background: { color: pal.bg },
          textColor: pal.text,
        },
        grid: {
          vertLines: { color: pal.grid },
          horzLines: { color: pal.grid },
        },
        width: macdContainerRef.current.clientWidth,
        height: PANEL_H,
        localization: etTimeOptions.localization,
        timeScale: {
          tickMarkFormatter: etTimeOptions.timeScale.tickMarkFormatter,
          timeVisible: true,
          secondsVisible: false,
          borderColor: pal.border,
        },
        rightPriceScale: {
          borderColor: pal.border,
        },
      });

      macdChartRef.current = chart;

      // Calculate MACD
      const closes = data.map(d => d.close);
      const { macd: macdLine, signal: signalLine } = calculateMACDSeries(closes);

      // Histogram data (MACD - Signal)
      const histogramSeries = chart.addSeries(HistogramSeries, {
        color: '#26a69a',
      });

      const histogramData: HistogramData[] = macdLine
        .map((macd, i) => {
          const hist = macd - signalLine[i];
          return {
            time: (data[i].time / 1000) as Time,
            value: hist,
            color: hist >= 0 ? '#26a69a' : '#ef5350',
          };
        })
        .filter((p) => !isNaN(p.value));

      histogramSeries.setData(histogramData);

      // MACD line
      const macdSeries = chart.addSeries(LineSeries, {
        color: '#2196F3',
        lineWidth: 2,
        title: 'MACD',
      });

      const macdLineData: LineData[] = macdLine
        .map((value, i) => ({ time: (data[i].time / 1000) as Time, value }))
        .filter((p) => !isNaN(p.value));

      macdSeries.setData(macdLineData);

      // Signal line
      const signalSeries = chart.addSeries(LineSeries, {
        color: '#FF9800',
        lineWidth: 2,
        title: 'Signal',
      });

      const signalLineData: LineData[] = signalLine
        .map((value, i) => ({ time: (data[i].time / 1000) as Time, value }))
        .filter((p) => !isNaN(p.value));

      signalSeries.setData(signalLineData);

      chart.timeScale().fitContent();

      const handleResize = () => {
        if (macdContainerRef.current && macdChartRef.current) {
          macdChartRef.current.applyOptions({
            width: macdContainerRef.current.clientWidth,
          });
        }
      };

      window.addEventListener('resize', handleResize);

      return () => {
        window.removeEventListener('resize', handleResize);
        disposeChart(macdChartRef);
      };
    } catch (error) {
      console.error('Error creating MACD panel:', error);
      disposeChart(macdChartRef);
    }
  }, [data, showMACD, folded.macd, theme]);

  return (
    <div className="indicator-panels">
      {showVolume && (
        <div className="panel-container">
          <button type="button" className="panel-header" aria-expanded={!folded.volume} onClick={() => toggleFold('volume')} title="Click to fold or unfold">
            <i>{folded.volume ? '▸' : '▾'}</i> Volume
          </button>
          {!folded.volume && <div ref={volumeContainerRef} className="panel-chart" />}
        </div>
      )}
      
      {showRSI && (
        <div className="panel-container">
          <button type="button" className="panel-header" aria-expanded={!folded.rsi} onClick={() => toggleFold('rsi')} title="Click to fold or unfold">
            <i>{folded.rsi ? '▸' : '▾'}</i> RSI (14)
          </button>
          {!folded.rsi && <div ref={rsiContainerRef} className="panel-chart" />}
        </div>
      )}
      
      {showMACD && (
        <div className="panel-container">
          <button type="button" className="panel-header" aria-expanded={!folded.macd} onClick={() => toggleFold('macd')} title="Click to fold or unfold">
            <i>{folded.macd ? '▸' : '▾'}</i> MACD (12, 26, 9)
          </button>
          {!folded.macd && <div ref={macdContainerRef} className="panel-chart" />}
        </div>
      )}
    </div>
  );
};
