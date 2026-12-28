import React from 'react';
import { FearGreedData } from '../types';
import './SymbolScoreChip.css';

interface Props {
  symbol: string;
  /** Null while loading, or when the chart has too few candles (50 are needed) */
  data: FearGreedData | null;
  onClick: () => void;
}

const colorFor = (s: number) => (s < 25 ? 'var(--down)' : s < 55 ? 'var(--warn)' : 'var(--up)');

/** The open symbol's own technical score, live with its chart; opens the Sentiment tab (which also has the market-wide index) */
export const SymbolScoreChip: React.FC<Props> = ({ symbol, data, onClick }) => {
  const c = data ? colorFor(data.value) : 'var(--muted)';
  return (
    <button type="button" className="fg-chip" onClick={onClick}
      title={data
        ? `${symbol} technicals: ${data.value} of 100 (${data.level}), from RSI, moving averages and volume of the chart you have open. 0 is fear (selling), 100 is greed (buying). Click for details`
        : `${symbol} technicals: needs at least 50 candles on the chart`}>
      <span className="fg-chip-label">{symbol}</span>
      <span className="fg-chip-bar">{data && <i style={{ left: `${data.value}%` }} />}</span>
      <span className="fg-chip-value" style={{ color: c }}>{data ? data.value : '—'}</span>
      {data && <span className="fg-chip-text" style={{ color: c }}>{data.level[0].toUpperCase() + data.level.slice(1)}</span>}
    </button>
  );
};
