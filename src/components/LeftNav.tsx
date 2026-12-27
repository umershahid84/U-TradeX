import React, { useState } from 'react';
import { SidebarTab, TAB_META } from './SidebarTabs';
import { Icon } from './Icon';
import type { ChartUiCommand, ChartUiState } from './TradingChart';
import './LeftNav.css';

interface Props {
  active: SidebarTab;
  onSelect: (tab: SidebarTab) => void;
  /** Number shown on the Air Gaps item (today's alerts) */
  airGapAlerts: number;
  onOpenDashboard: () => void;
  /** Which chart tools are open (null until the chart reports) and a way to toggle one */
  chartUi: ChartUiState | null;
  onChartTool: (id: ChartUiCommand['id']) => void;
}

const CHART_TOOLS: { id: ChartUiCommand['id']; icon: string; label: string; hint: string }[] = [
  { id: 'indicators', icon: 'indicators', label: 'Indicators', hint: 'Indicators, clouds and your saved scripts' },
  { id: 'alerts', icon: 'alerts', label: 'Alerts', hint: 'Price alerts' },
  { id: 'style', icon: 'style', label: 'Style', hint: 'Candle style, theme and colours' },
  { id: 'plan', icon: 'plan', label: 'Trade plan', hint: 'Drag entry, stop and target' },
  { id: 'autoplan', icon: 'autoplan', label: 'Auto plan', hint: 'Entry, stop and targets from the EMA clouds' },
  { id: 'politicians', icon: 'politicians', label: 'Congress marks', hint: 'Congress trades marked on the chart' },
];

const DRAW_TOOLS: { id: ChartUiCommand['id']; tool: string; icon: string; label: string; hint: string }[] = [
  { id: 'tool:none', tool: 'none', icon: 'cursor', label: 'Cursor', hint: 'Normal cursor (stop drawing)' },
  { id: 'tool:trendline', tool: 'trendline', icon: 'trendline', label: 'Trend line', hint: 'Click two points on the chart' },
  { id: 'tool:horizontal', tool: 'horizontal', icon: 'horizontal', label: 'Horizontal line', hint: 'Click a price' },
  { id: 'tool:rectangle', tool: 'rectangle', icon: 'rectangle', label: 'Rectangle', hint: 'Click two corners' },
  { id: 'tool:fibonacci', tool: 'fibonacci', icon: 'fibonacci', label: 'Fib retracement', hint: 'Draw a Fibonacci between two points' },
];

const VIEW_GROUPS: { id: string; label: string; tabs: SidebarTab[] }[] = [
  { id: 'market', label: 'Market', tabs: ['watchlist', 'scanner', 'options', 'trade'] },
  { id: 'strategy', label: 'Strategies', tabs: ['gatekeeper', 'airgaps', 'bots', 'backtest'] },
  { id: 'insight', label: 'Insight', tabs: ['sentiment', 'politicians'] },
];
const NAMES: Partial<Record<SidebarTab, string>> = { airgaps: 'Air Gaps', politicians: 'Congress trades', trade: 'Trade ticket', bots: 'Paper bot' };

const GROUP_KEY = 'leftNavFolded';
const loadFolded = (): Record<string, boolean> => {
  try { return JSON.parse(localStorage.getItem(GROUP_KEY) ?? '{}'); } catch { return {}; }
};

const KEY = 'leftNavCollapsed';

/**
 * The menu down the left side: the views of the side panel in three groups, then the chart's tools and drawing tools. It folds to
 * icons only; that and the folded groups are remembered.
 */
export const LeftNav: React.FC<Props> = ({ active, onSelect, airGapAlerts, onOpenDashboard, chartUi, onChartTool }) => {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setCollapsed((v) => {
      try {
        localStorage.setItem(KEY, v ? '0' : '1');
      } catch {
        /* storage unavailable */
      }
      return !v;
    });

  const [folded, setFolded] = useState<Record<string, boolean>>(loadFolded);
  const fold = (g: string) =>
    setFolded((f) => {
      const next = { ...f, [g]: !f[g] };
      try { localStorage.setItem(GROUP_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
      return next;
    });
  // a group heading that folds its items (the icon-only menu always shows every item)
  const head = (g: string, label: string) =>
    collapsed ? <div className="ln-head" /> : (
      <button type="button" className="ln-head ln-fold" onClick={() => fold(g)} aria-expanded={!folded[g]}>
        {label} <span className="ln-caret">{folded[g] ? '▸' : '▾'}</span>
      </button>
    );
  const open = (g: string) => collapsed || !folded[g];

  const item = (id: string, icon: string, label: string, on: boolean, onClick: () => void, badge?: number, hint?: string) => (
    <button key={id} type="button" className={`ln-item ${on ? 'on' : ''}`} onClick={onClick} title={collapsed ? label : hint} aria-current={on ? 'page' : undefined}>
      <span className="ln-icon"><Icon name={icon} /></span>
      {!collapsed && <span className="ln-label">{label}</span>}
      {!!badge && <span className="ln-badge">{badge > 99 ? '99+' : badge}</span>}
    </button>
  );

  const tool = (id: string, icon: string, label: string, on: boolean, onClick: () => void) => (
    <button key={id} type="button" className={`ln-tool ${on ? 'on' : ''}`} onClick={onClick} title={label} aria-label={label} aria-pressed={on}>
      <Icon name={icon} />
    </button>
  );

  return (
    <nav className={`left-nav ${collapsed ? 'collapsed' : ''}`} aria-label="Main menu">
      <button type="button" className="ln-collapse" onClick={toggle} title={collapsed ? 'Expand the menu' : 'Collapse the menu'} aria-label={collapsed ? 'Expand the menu' : 'Collapse the menu'}>
        <Icon name="menu" size={16} />{!collapsed && <span>Menu</span>}
      </button>
      {VIEW_GROUPS.map((g) => (
        <React.Fragment key={g.id}>
          {head(g.id, g.label)}
          {open(g.id) && <div className="ln-list">
            {g.tabs.map((id) => item(id, id, NAMES[id] ?? TAB_META.find((t) => t.id === id)!.label, active === id, () => onSelect(id), id === 'airgaps' ? airGapAlerts : undefined))}
            {g.id === 'strategy' && item('dash', 'dashboard', 'Air Gap dashboard', false, onOpenDashboard, undefined, 'Full-screen board of every air gap')}
          </div>}
        </React.Fragment>
      ))}
      {head('chart', 'Chart tools')}
      {open('chart') && <div className="ln-list">
        {CHART_TOOLS.map((t) => item(`tool-${t.id}`, t.icon, t.label, !!(chartUi as unknown as Record<string, unknown> | null)?.[t.id], () => onChartTool(t.id), t.id === 'alerts' ? chartUi?.alertCount : undefined, t.hint))}
      </div>}
      {head('draw', 'Draw')}
      {open('draw') && <div className="ln-draw">
        {DRAW_TOOLS.map((t) => tool(`draw-${t.id}`, t.icon, `${t.label}: ${t.hint}`, (chartUi?.tool ?? 'none') === t.tool, () => onChartTool(t.id)))}
        {tool('draw-undo', 'undo', 'Undo the last drawing', false, () => onChartTool('undo'))}
        {tool('draw-clear', 'trash', 'Clear all drawings', false, () => onChartTool('clear'))}
      </div>}
    </nav>
  );
};
