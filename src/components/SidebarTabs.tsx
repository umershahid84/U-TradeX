import React from 'react';
import { Icon } from './Icon';
import './SidebarTabs.css';

export type SidebarTab = 'watchlist' | 'scanner' | 'bots' | 'trade' | 'options' | 'sentiment' | 'politicians' | 'airgaps' | 'gatekeeper' | 'backtest' | 'heatmap';

export const TAB_META: { id: SidebarTab; label: string }[] = [
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'scanner', label: 'Scanner' },
  { id: 'heatmap', label: 'Heat map' },
  { id: 'airgaps', label: 'Air Gaps' },
  { id: 'gatekeeper', label: 'Gatekeeper' },
  { id: 'backtest', label: 'Backtest' },
  { id: 'bots', label: 'Bots' },
  { id: 'trade', label: 'Trade' },
  { id: 'options', label: 'Options' },
  { id: 'sentiment', label: 'Sentiment' },
  { id: 'politicians', label: 'Congress' },
];

interface SidebarTabsProps {
  active: SidebarTab;
  onChange: (tab: SidebarTab) => void;
  /** Collapse button shown at the start of the bar (desktop) */
  onCollapse?: () => void;
}

export const SidebarTabs: React.FC<SidebarTabsProps> = ({ active, onChange, onCollapse }) => (
  <div className="sidebar-tabs" role="tablist">
    {onCollapse && (
      <button type="button" className="tabs-collapse" onClick={onCollapse} title="Hide sidebar" aria-label="Hide sidebar">
        ▶
      </button>
    )}
    {TAB_META.map((t) => (
      <button
        key={t.id}
        type="button"
        role="tab"
        aria-selected={active === t.id}
        className={active === t.id ? 'active' : ''}
        onClick={() => onChange(t.id)}
      >
        <span className="tab-icon"><Icon name={t.id} /></span>
        {t.label}
      </button>
    ))}
  </div>
);
