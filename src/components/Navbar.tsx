import React, { useEffect, useState } from 'react';
import { TimeFrame, TimeRange } from '../types';
import { Logo } from './Logo';
import { Icon } from './Icon';
import './Navbar.css';

interface NavbarProps {
  symbol: string;
  timeframe: TimeFrame;
  timeRange: TimeRange;
  onSymbolChange: (symbol: string) => void;
  onTimeframeChange: (timeframe: TimeFrame) => void;
  onTimeRangeChange: (range: TimeRange) => void;
  /** Rendered at the end of the bar, e.g. the portfolio summary */
  children?: React.ReactNode;
}

const TIMEFRAMES: TimeFrame[] = [
  '1s', '5s', '10s', '15s', '30s', '1m', '2m', '5m', '10m', '15m', '30m',
  '1h', '4h', 'D', 'W', 'M', '1Q', '1Y'
];

const QUICK: TimeFrame[] = ['1m', '5m', '10m', '15m', '1h', '4h', 'D', 'W'];
const TF_NAME: Partial<Record<TimeFrame, string>> = {
  '1s': '1 second', '5s': '5 seconds', '10s': '10 seconds', '15s': '15 seconds', '30s': '30 seconds', '1m': '1 minute', '2m': '2 minutes', '5m': '5 minutes', '10m': '10 minutes',
  '15m': '15 minutes', '30m': '30 minutes', '1h': '1 hour', '4h': '4 hours', D: 'Daily', W: 'Weekly', M: 'Monthly', '1Q': 'Quarterly', '1Y': 'Yearly',
};

const TIME_RANGES: { label: string; value: TimeRange }[] = [
  { label: '1 day', value: '1D' },
  { label: '5 days', value: '5D' },
  { label: '1 month', value: '1M' },
  { label: '3 months', value: '3M' },
  { label: '6 months', value: '6M' },
  { label: 'This year', value: 'YTD' },
  { label: '1 year', value: '1Y' },
  { label: '5 years', value: '5Y' },
  { label: 'All', value: 'MAX' },
];

export const Navbar: React.FC<NavbarProps> = ({
  symbol,
  timeframe,
  timeRange,
  onSymbolChange,
  onTimeframeChange,
  onTimeRangeChange,
  children,
}) => {
  const [searchValue, setSearchValue] = useState(symbol);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchValue.trim()) {
      onSymbolChange(searchValue.trim().toUpperCase());
    }
  };

  // the box always names the symbol on screen, also when it was picked from a list
  useEffect(() => setSearchValue(symbol), [symbol]);

  return (
    <nav className="navbar">
      <div className="navbar-brand">
        <Logo size={28} />
        <h1>U-Trade<span className="brand-x">X</span></h1>
        <span className="brand-tag" title="Orders here use pretend money. Nothing is ever sent to a broker.">Paper</span>
      </div>

      <form onSubmit={handleSearch} className="symbol-search" role="search">
        <Icon name="search" size={16} />
        <input
          type="text"
          value={searchValue}
          onChange={(e) => setSearchValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          placeholder="Symbol, e.g. AAPL"
          aria-label="Symbol"
          className="search-input"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
        />
      </form>

      <div className="nav-times">
        <div className="seg" role="group" aria-label="Candle size">
          {QUICK.map((tf) => (
            <button key={tf} type="button" className={timeframe === tf ? 'active' : ''} aria-pressed={timeframe === tf} title={TF_NAME[tf]} onClick={() => onTimeframeChange(tf)}>
              {tf}
            </button>
          ))}
          <select className={QUICK.includes(timeframe) ? '' : 'active'} value={QUICK.includes(timeframe) ? '' : timeframe} onChange={(e) => e.target.value && onTimeframeChange(e.target.value as TimeFrame)} aria-label="More candle sizes" title="More candle sizes">
            <option value="">More</option>
            {TIMEFRAMES.filter((tf) => !QUICK.includes(tf)).map((tf) => <option key={tf} value={tf}>{TF_NAME[tf] ?? tf}</option>)}
          </select>
        </div>
        <label className="nav-range" title="How much history the chart loads">
          History
          <select value={timeRange} onChange={(e) => onTimeRangeChange(e.target.value as TimeRange)}>
            {TIME_RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>
      </div>

      {children}
    </nav>
  );
};
