import React from 'react';

// One set of line icons drawn on a 24 x 24 grid, coloured by the text around them
const PATHS: Record<string, string> = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16.2 16.2 21 21',
  watchlist: 'm12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8Z',
  scanner: 'M12 12 18.4 5.6M12 21a9 9 0 1 1 9-9M12 16.5A4.5 4.5 0 1 1 16.5 12',
  heatmap: 'M4 4h16v16H4ZM12 4v16M12 10h8M4 14h8M16 10v10',
  airgaps: 'M4 4h16M4 20h16M12 7v10M9 9.5 12 7l3 2.5M9 14.5l3 2.5 3-2.5',
  gatekeeper: 'M5 21V5l7-2.5L19 5v16M3 21h18M9.5 21v-7a2.5 2.5 0 0 1 5 0v7',
  backtest: 'M4 12a8 8 0 1 0 2.6-5.9M4 4v4h4M12 8v4.5l3 1.8',
  bots: 'M6 9h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM12 9V5M12 4.5v.01M9 14v1M15 14v1',
  trade: 'M4 8h14M14.5 4.5 18 8l-3.500 3.500M20 16H6M9.500 12.500 6 16l3.500 3.500',
  options: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9ZM12 12v.01',
  sentiment: 'M4 17a8 8 0 1 1 16 0M12 17l3.500-5M4 17h2M18 17h2',
  politicians: 'M4 9.500 12 4l8 5.500ZM5 20h14M6.500 10v7.500M10.200 10v7.500M13.800 10v7.500M17.500 10v7.500',
  indicators: 'M3 16.500 8 10l4 4 5-7.500 4 4.500M3 21h18',
  alerts: 'M6 16.500V11a6 6 0 1 1 12 0v5.500l1.500 1.500h-15ZM10 20.500a2.200 2.200 0 0 0 4 0',
  style: 'M8 3v3M8 14v4M5.500 6h5v8h-5ZM16 6v3M16 17v4M13.500 9h5v8h-5Z',
  plan: 'M4 6h16M4 12h10M4 18h16M18 9.500v5',
  autoplan: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM15.500 8.500l-2 5-5 2 2-5Z',
  cursor: 'm5 4 14 6.500-6 2-2.500 6.500Z',
  trendline: 'M5.500 18.500 18.500 5.500M4 20.200v.01M20 4v.01M3.800 18.600a1.600 1.600 0 1 0 1.600 1.600M18.600 5.400A1.600 1.600 0 1 0 20.200 3.800',
  horizontal: 'M3 12h18M7 9.500v5M17 9.500v5',
  rectangle: 'M4 6.500h16v11H4Z',
  fibonacci: 'M4 5h16M4 10h16M4 14h16M4 19h16M6 19 18 5',
  vertical: 'M12 3v18M9.500 7h5M9.500 17h5',
  measure: 'm3.500 15.500 12-12 5 5-12 12ZM7.500 11.500l2 2M10.500 8.500l3 3M13.500 5.500l2 2',
  magnet: 'M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4ZM6 8h4M14 8h4',
  lock: 'M6 11h12v9H6ZM8.500 11V8a3.500 3.500 0 0 1 7 0v3',
  unlock: 'M6 11h12v9H6ZM8.500 11V8a3.500 3.500 0 0 1 6.700-1.500',
  copy: 'M9 9h11v11H9ZM5 15H4V4h11v1',
  redo: 'm15 14 4.500-4.500L15 5M19.500 9.500h-9a5.500 5.500 0 0 0 0 11h3',
  undo: 'M9 14 4.500 9.500 9 5M5 9.500h9a5.500 5.500 0 0 1 0 11h-3',
  trash: 'M4.500 7h15M9 7V4.500h6V7M6.500 7l1 13h9l1-13M10 11v5.500M14 11v5.500',
  dashboard: 'M4 4h7v9H4ZM13 4h7v5h-7ZM13 11h7v9h-7ZM4 15h7v5H4Z',
  layout: 'M4 5h16v14H4ZM15 5v14M4 14h11',
  chart: 'M4 4v16h16M8 15l3.500-4.500 3 2.500L20 7',
  account: 'M4 7.500h16V19H4ZM4 7.500 6 5h10l1.500 2.500M16 13.200v.01',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM5 20.500a7 7 0 0 1 14 0',
  plug: 'M9 3v5M15 3v5M6.500 8h11v3.500a5.500 5.500 0 0 1-11 0ZM12 17v4',
  menu: 'M4 7h16M4 12h16M4 17h16',
  more: 'M6 12v.01M12 12v.01M18 12v.01',
};

export type IconName = string;

export const Icon: React.FC<{ name: IconName; size?: number }> = ({ name, size = 18 }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={/^M6 12v/.test(PATHS[name] ?? '') ? 2.6 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={PATHS[name] ?? PATHS.chart} />
  </svg>
);
