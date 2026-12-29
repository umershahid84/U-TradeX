import { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { Navbar } from './components/Navbar';
import { TradingChart } from './components/TradingChart';
import { TradingPanel } from './components/TradingPanel';
import { PortfolioBar } from './components/PortfolioBar';
import { SidebarTabs, SidebarTab, TAB_META } from './components/SidebarTabs';
import { QuickTrade } from './components/QuickTrade';
import { PositionsStrip } from './components/PositionsStrip';
import { SymbolScoreChip } from './components/SymbolScoreChip';
import { Watchlist } from './components/Watchlist';
import { FearGreedIndicator } from './components/FearGreedIndicator';
import { TPSLPanel } from './components/TPSLPanel';
import { OptionsPanel } from './components/OptionsPanel';
import { usePaperTrading } from './hooks/usePaperTrading';
import { optionKey } from './utils/paperAccount';
import { closeTime } from './utils/marketCalendar';
import { usePriceAlerts } from './hooks/usePriceAlerts';
import { Toasts } from './components/Toasts';
import { LateDayChip } from './components/LateDayChip';
import { Scanner } from './components/Scanner';
import { Politicians } from './components/Politicians';
import { AirGaps } from './components/AirGaps';
import { Backtest } from './components/Backtest';
import { HeatMap } from './components/HeatMap';
import { Gatekeeper } from './components/Gatekeeper';
import { AirGapDashboard } from './components/AirGapDashboard';
import { Workspace } from './components/Workspace';
import { Icon } from './components/Icon';
import { TickerLogo } from './components/TickerLogo';
import { FullName } from './components/FullName';
import { LayoutMenu } from './components/LayoutMenu';
import { SchwabButton } from './components/SchwabDialog';
import { cloudOn } from './cloud/config';
import { DATA_BACK, bridgeMode } from './cloud/bridge';
import { ConnectButton } from './cloud/BridgeDialog';
import { LeftNav } from './components/LeftNav';
import type { ChartUiCommand, ChartUiState } from './components/TradingChart';
import type { Rects } from './utils/gridLayout';
import { GapAlert, useAirGapScanner } from './hooks/useAirGapScanner';
import { BotLab } from './components/BotLab';
import { useOrbBot } from './hooks/useOrbBot';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RealMarketDataService, QuoteDetails } from './services/realMarketData';
import { aggregate4h, aggregateBars } from './utils/htfEma';
import { FuturesMove, futuresMoveSinceClose, tradesAroundTheClock } from './utils/futuresContext';
import { Session, SESSION_COLOR, SESSION_LABEL, sessionAt } from './utils/marketSessions';
import {
  calculateFearGreed,
  calculateSMA,
  calculateRSI,
} from './utils/indicators';
import { MIN_AUTOCHART_BARS } from './utils/autoChart';
import { TimeFrame, TimeRange, ChartData, FearGreedData, MarketFearGreed, TakeProfitStopLoss, Order, TrailingStop } from './types';
import './App.css';
import './largeScreen.css';

const AccountMenu = lazy(() => import('./cloud/AccountMenu'));
const marketData = RealMarketDataService.getInstance();

// The whole-app workspace: arrangements of the four panels on a 12-column grid that is 24 rows tall
export type WsPreset = 'standard' | 'chart' | 'wide';
const WS_ROWS = 24;
const WS_DEFAULTS: Record<WsPreset, Rects> = {
  standard: { chart: { x: 0, y: 0, w: 9, h: 17 }, positions: { x: 0, y: 17, w: 9, h: 7 }, sidebar: { x: 9, y: 0, w: 3, h: 18 }, trade: { x: 9, y: 18, w: 3, h: 6 } },
  chart: { chart: { x: 0, y: 0, w: 10, h: 18 }, positions: { x: 0, y: 18, w: 10, h: 6 }, sidebar: { x: 10, y: 0, w: 2, h: 18 }, trade: { x: 10, y: 18, w: 2, h: 6 } },
  wide: { chart: { x: 0, y: 0, w: 7, h: 17 }, positions: { x: 0, y: 17, w: 7, h: 7 }, sidebar: { x: 7, y: 0, w: 5, h: 18 }, trade: { x: 7, y: 18, w: 5, h: 6 } },
};

const readWatchlistSymbols = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem('watchlist') ?? '[]');
    return Array.isArray(v) ? v.filter((x: unknown): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const fmtMove = (change: number | null, pct: number | null) =>
  change == null || pct == null ? '' : `${change >= 0 ? '+' : '-'}${Math.abs(change).toFixed(2)} (${pct >= 0 ? '+' : '-'}${Math.abs(pct).toFixed(2)}%)`;

// Regular-session close and extended-hours moves, e.g. "At close $344.63 -4.28" then "After hours $345.10 +0.47"
const SessionMoves = ({ quote }: { quote: QuoteDetails | null }) => {
  if (!quote) return null;
  const rows: { key: string; label: string; icon: string; price: number | null; change: number | null; pct: number | null; color: string }[] = [
    { key: 'reg', label: 'At close', icon: '', price: quote.regularPrice, change: quote.regularChange, pct: quote.regularChangePercent, color: SESSION_COLOR.regular },
    { key: 'pre', label: 'Pre-market', icon: '☀', price: quote.preMarketPrice, change: quote.preMarketChange, pct: quote.preMarketChangePercent, color: SESSION_COLOR.pre },
    { key: 'post', label: 'After hours', icon: '🌙', price: quote.postMarketPrice, change: quote.postMarketChange, pct: quote.postMarketChangePercent, color: SESSION_COLOR.post },
    { key: 'night', label: 'Overnight', icon: '🌌', price: quote.overnightPrice ?? null, change: quote.overnightChange ?? null, pct: quote.overnightChangePercent ?? null, color: SESSION_COLOR.overnight },
  ];
  // Pre-market belongs to the day ahead, after-hours to the day just finished: show only the live one
  const visible = rows.filter((r) => {
    // while the market is open the price and its change are already shown large
    if (r.price == null || quote.marketState === 'REGULAR') return false;
    if (r.key === 'pre') return quote.marketState === 'PRE';
    if (r.key === 'post') return quote.marketState !== 'REGULAR' && quote.marketState !== 'PRE';
    if (r.key === 'night') return quote.marketState === 'OVERNIGHT';
    return true;
  });
  return (
    <div className="session-moves">
      {visible.map((r) => (
        <div key={r.key} className="session-move">
          <span className="sm-label" style={{ color: r.color }}>{r.icon} {r.label}</span>
          <span className="sm-price">${r.price!.toFixed(2)}</span>
          <span className={`sm-change ${(r.change ?? 0) >= 0 ? 'up' : 'down'}`}>{fmtMove(r.change, r.pct)}</span>
        </div>
      ))}
      {quote.marketState !== 'REGULAR' && !!quote.timestamp && (
        <div className="session-move"><span className="sm-label">Last trade {new Date(quote.timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</span></div>
      )}
    </div>
  );
};

const MOBILE_QUERY = '(max-width: 900px)';

// True on phone-sized screens, where the layout stacks into a single scrolling column
const useIsMobile = (): boolean => {
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
};

// Length in ms of an intraday Yahoo interval; 0 for daily and above
/** Seconds timeframes: no data source offers second candles, so they are built here from the live price, from now on */
const NO_DATA: ChartData[] = [];
const SECONDS_TF: Record<string, number> = { '1s': 1, '5s': 5, '10s': 10, '15s': 15, '30s': 30 };

const intradayIntervalMs = (interval: string): number => {
  const m = /^(\d+)(m|h)$/.exec(interval);
  if (!m) return 0;
  return Number(m[1]) * (m[2] === 'h' ? 3600000 : 60000);
};

const getStorageValue = (key: string, fallback: string): string => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};

const setStorageValue = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`Unable to persist ${key}`, error);
  }
};

// Yahoo ranges, shortest to longest
const RANGE_ORDER = ['1d', '5d', '1mo', '3mo', '6mo', 'ytd', '1y', '2y', '5y', '10y', 'max'];

// The least history that gives a usable chart for each candle size: a monthly candle over a
// one-day range would be a single bar
const MIN_RANGE_FOR_INTERVAL: Record<string, string> = {
  '10m': '5d',
  '15m': '5d',
  '30m': '1mo',
  '1h': '1mo',
  '4h': '3mo',
  '1d': '6mo',
  '1wk': '2y',
  '1mo': '10y',
  '3mo': 'max',
};

const effectiveRange = (range: string, interval: string): string => {
  const min = MIN_RANGE_FOR_INTERVAL[interval];
  if (!min) return range;
  return RANGE_ORDER.indexOf(range) < RANGE_ORDER.indexOf(min) ? min : range;
};

const RANGE_LABEL: Record<string, string> = {
  '5d': '5 days', '1mo': '1 month', '3mo': '3 months', '6mo': '6 months', ytd: 'year to date',
  '1y': '1 year', '2y': '2 years', '5y': '5 years', '10y': '10 years', max: 'all history',
};

const INTERVAL_NAME: Record<string, string> = {
  '10m': '10-minute', '15m': '15-minute', '30m': '30-minute', '1h': 'hourly', '4h': '4-hour', '1d': 'daily', '1wk': 'weekly', '1mo': 'monthly', '3mo': 'quarterly',
};

const TIMEFRAMES: TimeFrame[] = ['1s', '5s', '10s', '15s', '30s', '1m', '2m', '5m', '10m', '15m', '30m', '1h', '4h', 'D', 'W', 'M', '1Q', '1Y'];
const TIME_RANGES: TimeRange[] = ['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '5Y', 'MAX'];
const oneOf = <T extends string>(list: T[], v: string, fallback: T): T => ((list as string[]).includes(v) ? (v as T) : fallback);

const TAB_IDS: SidebarTab[] = ['watchlist', 'scanner', 'bots', 'trade', 'options', 'sentiment', 'politicians', 'airgaps', 'gatekeeper', 'backtest', 'heatmap'];

const loadTab = (): SidebarTab => {
  const saved = getStorageValue('sidebarTab', 'watchlist');
  return (TAB_IDS as string[]).includes(saved) ? (saved as SidebarTab) : 'watchlist';
};

// the phone's bottom bar slides sideways: the views used most come first
const NAV_FIRST: SidebarTab[] = ['trade', 'options', 'watchlist'];
const NAV_ORDER: SidebarTab[] = [...NAV_FIRST, ...TAB_META.map((t) => t.id).filter((id) => !NAV_FIRST.includes(id))];

function App() {
  const [symbol, setSymbol] = useState(() => {
    return getStorageValue('lastViewedSymbol', 'AAPL');
  });
  // the chart opens the way it was left
  const [timeframe, setTimeframe] = useState<TimeFrame>(() => oneOf(TIMEFRAMES, getStorageValue('lastTimeframe', ''), '5m'));
  const [timeRange, setTimeRange] = useState<TimeRange>(() => oneOf(TIME_RANGES, getStorageValue('lastTimeRange', ''), '1D'));
  useEffect(() => {
    setStorageValue('lastTimeframe', timeframe);
    setStorageValue('lastTimeRange', timeRange);
  }, [timeframe, timeRange]);
  // goes up when prices are available again after the data bridge was away: the chart then loads anew, everything else stays as it is
  const [dataBack, setDataBack] = useState(0);
  useEffect(() => {
    const back = () => setDataBack((n) => n + 1);
    window.addEventListener(DATA_BACK, back);
    return () => window.removeEventListener(DATA_BACK, back);
  }, []);
  const [chartData, setChartData] = useState<ChartData[]>([]);
  const [currentPrice, setCurrentPrice] = useState<number>(0);
  // the symbol the candles on screen belong to: a chart for another symbol is never given them
  const [dataSymbol, setDataSymbol] = useState('');
  // Sentiment of the charted symbol; null until there is enough data to read
  const [fearGreedData, setFearGreedData] = useState<FearGreedData | null>(null);
  const [marketFearGreed, setMarketFearGreed] = useState<MarketFearGreed | null>(null);
  const [marketFearGreedError, setMarketFearGreedError] = useState('');
  // Take-profit / stop-loss levels per symbol. The ref is the source of truth for the price-tick checks
  // so a level can fire exactly once; the state drives the chart lines.
  const tpslRef = useRef<Map<string, TakeProfitStopLoss>>(
    (() => {
      try {
        const saved = JSON.parse(localStorage.getItem('tpslLevels') || '[]') as TakeProfitStopLoss[];
        return new Map(saved.filter((t) => t && typeof t.symbol === 'string').map((t) => [t.symbol, t]));
      } catch {
        return new Map();
      }
    })()
  );
  const [tpslSettings, setTpslSettings] = useState<Map<string, TakeProfitStopLoss>>(() => new Map(tpslRef.current));
  const updateTpsl = useCallback((fn: (m: Map<string, TakeProfitStopLoss>) => void) => {
    const next = new Map(tpslRef.current);
    fn(next);
    tpslRef.current = next;
    setTpslSettings(next);
    try {
      localStorage.setItem('tpslLevels', JSON.stringify([...next.values()]));
    } catch {
      /* storage unavailable */
    }
  }, []);
  // changed in another tab, or taken over from another device
  useEffect(() => {
    const take = (e: StorageEvent) => {
      if (e.key !== 'tpslLevels') return;
      try {
        const next = new Map((JSON.parse(e.newValue || '[]') as TakeProfitStopLoss[]).filter((t) => t && typeof t.symbol === 'string').map((t) => [t.symbol, t]));
        tpslRef.current = next;
        setTpslSettings(next);
      } catch {
        /* unreadable: keep ours */
      }
    };
    window.addEventListener('storage', take);
    return () => window.removeEventListener('storage', take);
  }, []);
  // On by default so pre-market and after-hours trading shows on the chart
  const [includeAfterHours, setIncludeAfterHours] = useState(() => getStorageValue('extendedHours', 'true') !== 'false');
  useEffect(() => setStorageValue('extendedHours', String(includeAfterHours)), [includeAfterHours]);
  const [quoteDetails, setQuoteDetails] = useState<QuoteDetails | null>(null);
  // where the chart's candles came from (Moomoo, Moomoo + Yahoo history, or Yahoo)
  const [chartSource, setChartSource] = useState('');
  const [session, setSession] = useState<Session>(() => sessionAt(Date.now()));
  // Index futures trade almost around the clock, so they show how the market is moving while stocks have no overnight price
  const [futures, setFutures] = useState<FuturesMove[]>([]);
  // writes down the day's best 0DTE calls and puts of SPY and QQQ while the app is open (Options tab → Pick log)
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'connecting' | 'disconnected'>('connecting');
  const [dataError, setDataError] = useState<string>('');
  // Set when the chosen range was too short for the candle size and was lengthened
  const [rangeNote, setRangeNote] = useState('');
  const isMobile = useIsMobile();
  const [tab, setTab] = useState<SidebarTab>(loadTab);
  // Phones show either the chart or one tab at a time, switched from the bottom bar
  const [mobileView, setMobileView] = useState<'chart' | 'positions' | SidebarTab>(() => {
    const v = sessionStorage.getItem('mobileView') ?? '';
    return v === 'positions' || (TAB_IDS as string[]).includes(v) ? (v as 'positions' | SidebarTab) : 'chart';
  });
  useEffect(() => sessionStorage.setItem('mobileView', mobileView), [mobileView]);
  const navRef = useRef<HTMLElement>(null);
  // slide the phone's bottom bar so the open view is in sight
  useEffect(() => {
    const bar = navRef.current, btn = bar?.querySelector<HTMLElement>('button.active');
    if (bar && btn) bar.scrollTo({ left: btn.offsetLeft - (bar.clientWidth - btn.offsetWidth) / 2, behavior: 'smooth' });
  }, [mobileView]);
  // phones: the lines under the price (sessions, closing read, futures, data source)
  const [headerMore, setHeaderMore] = useState(() => getStorageValue('headerMore', 'false') === 'true');
  const [stripOpen, setStripOpen] = useState(() => getStorageValue('positionsStripOpen', 'false') === 'true');
  const [showRightSidebar, setShowRightSidebar] = useState(() => {
    return getStorageValue('showRightSidebar', 'true') !== 'false';
  });

  const {
    account,
    available,
    placeOrder,
    cancelOrder,
    resetAccount,
    updatePositionPrices,
    buyOption,
    sellOption,
    sellOptionByKey,
    setOptionLevels,
    setOptionPremiums,
    settleOptions,
    clearClosedTrades,
    fillPendingOrders,
    heldQuantity,
  } = usePaperTrading();

  const { alerts, toasts, pushToast, addAlert, moveAlert, removeAlert, clearTriggered, check: checkAlerts, dismissToast } = usePriceAlerts();
  // The live-price subscription is created once per symbol, so reach the latest check through a ref
  const checkAlertsRef = useRef(checkAlerts);
  checkAlertsRef.current = checkAlerts;

  // Map TimeRange to Yahoo Finance range format
  const getYahooRange = (range: TimeRange): string => {
    const map: Record<TimeRange, string> = {
      '1D': '1d',
      '5D': '5d',
      '1M': '1mo',
      '3M': '3mo',
      '6M': '6mo',
      'YTD': 'ytd',
      '1Y': '1y',
      '5Y': '5y',
      'MAX': 'max',
    };
    return map[range] || '1d';
  };

  // Map TimeFrame to Yahoo Finance interval format
  const getYahooInterval = (tf: TimeFrame): string => {
    const map: Record<TimeFrame, string> = {
      '1s': '1m',  // Yahoo doesn't support seconds, use 1m as closest
      '5s': '1m',
      '10s': '1m',
      '15s': '1m',
      '30s': '1m',
      '1m': '1m',
      '2m': '2m',
      '5m': '5m',
      '10m': '5m', // Yahoo has no 10-minute candles; merged from 5-minute ones below
      '15m': '15m',
      '30m': '30m',
      '1h': '1h',
      '4h': '1h', // Yahoo has no 4-hour candles; built from hourly ones below
      'D': '1d',
      'W': '1wk',
      'M': '1mo',
      '1Q': '3mo',
      '1Y': '3mo',
    };
    return map[tf] || '5m';
  };

  const checkTPSL = useCallback((symbol: string, price: number) => {
    let tpsl = tpslRef.current.get(symbol);
    if (!tpsl) return;

    const held = heldQuantity(symbol);
    if (!held) return;

    const short = held < 0;

    // Trailing stop: pull the stop along behind the price, never back the other way
    if (tpsl.trailing) {
      const dist = tpsl.trailing.type === 'percent' ? (price * tpsl.trailing.value) / 100 : tpsl.trailing.value;
      const candidate = Math.round((short ? price + dist : price - dist) * 100) / 100;
      const cur = tpsl.stopLoss;
      if (cur === undefined || (short ? candidate < cur : candidate > cur)) {
        const trailed = { ...tpsl, stopLoss: candidate };
        updateTpsl((m) => m.set(symbol, trailed));
        tpsl = trailed;
      }
    }
    const hitTP = !!tpsl.takeProfit && (short ? price <= tpsl.takeProfit : price >= tpsl.takeProfit);
    const hitSL = !!tpsl.stopLoss && (short ? price >= tpsl.stopLoss : price <= tpsl.stopLoss);
    if (!hitTP && !hitSL) return;

    // Drop the levels first (synchronously) so a second price tick cannot close the position twice
    updateTpsl((m) => m.delete(symbol));
    pushToast(`${hitTP ? '🎯 Take profit' : '🛑 Stop loss'} hit`, `Closed ${symbol} ${short ? 'short' : 'long'} at $${price.toFixed(2)}`, symbol);
    placeOrder({
      symbol,
      type: 'market',
      side: short ? 'buy' : 'sell',
      quantity: Math.abs(held),
      price,
    });
  }, [heldQuantity, placeOrder, updateTpsl, pushToast]);

  // Every price tick: fill limit orders that were reached (arming their TP/SL / trailing stop), then check the exits
  const onTick = useCallback((sym: string, price: number) => {
    const { filled, refused } = fillPendingOrders(sym, price);
    refused.forEach((o) => pushToast(`Limit ${o.side} cancelled`, `${o.quantity} ${o.symbol}: not enough available cash when the price was reached`, o.symbol));
    filled.forEach((o) => {
      pushToast(`Limit ${o.side} filled`, `${o.quantity} ${o.symbol} @ $${o.price.toFixed(2)}`, o.symbol);
      // levels belong to the position the order opened: selling part of a long must not arm a short's levels on it
      const opened = Math.sign(heldQuantity(o.symbol)) === (o.side === 'buy' ? 1 : -1);
      if (opened && (o.takeProfit !== undefined || o.stopLoss !== undefined || o.trailing)) {
        updateTpsl((m) =>
          m.set(o.symbol, { symbol: o.symbol, takeProfit: o.takeProfit, stopLoss: o.stopLoss, trailing: o.trailing })
        );
      }
    });
    checkTPSL(sym, price);
  }, [fillPendingOrders, heldQuantity, checkTPSL, updateTpsl, pushToast]);

  // Levels belong to an open position: forget them once it is closed
  useEffect(() => {
    const open = new Set(account.positions.map((p) => p.symbol));
    if ([...tpslRef.current.keys()].some((k) => !open.has(k))) {
      updateTpsl((m) => [...m.keys()].forEach((k) => { if (!open.has(k)) m.delete(k); }));
    }
  }, [account.positions, updateTpsl]);

  // Load chart data when symbol or timeframe changes
  const shownSymbol = useRef(symbol);
  useEffect(() => {
    // another symbol: never leave the previous symbol's candles and price on screen under the new name
    if (shownSymbol.current !== symbol) {
      shownSymbol.current = symbol;
      setChartData([]);
      setDataSymbol('');
      setCurrentPrice(0);
    }
    const loadData = async () => {
      setConnectionStatus('connecting');
      setDataError('');
      setFearGreedData(null); // don't show the previous symbol's reading while loading
      const yahooInterval = getYahooInterval(timeframe);
      const requestedRange = getYahooRange(timeRange);
      const yahooRange = effectiveRange(requestedRange, timeframe === '4h' ? '4h' : timeframe === '10m' ? '10m' : yahooInterval);
      setRangeNote(
        yahooRange !== requestedRange
          ? `Showing ${RANGE_LABEL[yahooRange] ?? yahooRange} of ${INTERVAL_NAME[timeframe === '4h' ? '4h' : timeframe === '10m' ? '10m' : yahooInterval] ?? yahooInterval} candles`
          : ''
      );
      
      // second candles have no history: start empty and build them from the live price
      if (SECONDS_TF[timeframe]) {
        setChartData([]);
        setDataSymbol(symbol);
        setRangeNote(`${timeframe} candles are built from the live price since you opened this chart (no history, no volume)`);
        setChartSource('live price');
        setConnectionStatus('connecting');
        return;
      }

      try {
        const toTimeframe = (bars: ChartData[]) =>
          timeframe === '10m' ? aggregateBars(bars, 10 * 60 * 1000) : timeframe === '4h' ? aggregate4h(bars) : bars;
        const raw = await marketData.fetchChartData(symbol, yahooInterval, yahooRange, includeAfterHours);
        let data = toTimeframe(raw);
        // Today alone can be only a handful of candles (early in the session, or with extended hours off), too few to
        // read the chart or for Auto Charting (30+). Show the last five days instead, like other platforms do.
        const intraday = !['1d', '1wk', '1mo', '3mo'].includes(yahooInterval);
        if (intraday && yahooRange === '1d' && data.length < MIN_AUTOCHART_BARS) {
          const more = toTimeframe(await marketData.fetchChartData(symbol, yahooInterval, '5d', includeAfterHours));
          if (more.length > data.length) {
            data = more;
            setRangeNote('Showing 5 days: today has too few candles so far');
          }
        }
        setChartData(data);
        setDataSymbol(symbol);
        setChartSource(marketData.lastChartSource);
        
        if (data.length > 0) {
          setCurrentPrice(data[data.length - 1].close);
          setConnectionStatus('connected');
        } else {
          // No data returned, but request succeeded
          setConnectionStatus('disconnected');
          console.warn('No chart data returned for symbol:', symbol);
        }
      } catch (error) {
        console.error('Error loading data:', error);
        setChartData([]);
        setChartSource('');
        const msg = error instanceof Error ? error.message : String(error);
        // an index has no candles from Moomoo but can still have a price (implied from its options): say so, the price feed decides the status
        if (/US index/.test(msg)) {
          setRangeNote(msg.replace(/^Moomoo:\s*/, ''));
          setDataError('');
        } else {
          setDataError(msg);
          setConnectionStatus('disconnected');
        }
      }
    };

    loadData();
  }, [symbol, timeframe, timeRange, includeAfterHours, dataBack]);

  // The price subscriptions below must not restart whenever these callbacks are recreated (that happens on most
  // renders): a restart drops the live stream and reconnects. They read the newest callbacks through this ref.
  const tickRef = useRef({ updatePositionPrices, onTick });
  tickRef.current = { updatePositionPrices, onTick };

  // Subscribe to live price updates for current symbol
  useEffect(() => {
    const unsubscribe = marketData.subscribeToPrice(symbol, (price) => {
      setCurrentPrice(price);
      
      // Update chart with new price
      setChartData((prevData) => {
        const secs = SECONDS_TF[timeframe];
        if (secs) {
          const ms = secs * 1000;
          const bucket = Math.floor(Date.now() / ms) * ms;
          const last = prevData[prevData.length - 1];
          if (last && last.time === bucket) {
            const next = prevData.slice(0, -1);
            next.push({ ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) });
            return next;
          }
          const open = last ? last.close : price;
          return [...prevData, { time: bucket, open, high: Math.max(open, price), low: Math.min(open, price), close: price, volume: 0 }].slice(-3000);
        }
        const newData = [...prevData];
        const lastBar = newData[newData.length - 1];

        // Start a new candle once the current bar's interval has elapsed
        // 4-hour bars follow the trading session, not the clock, so they only update; they don't roll
        const barMs = timeframe === '4h' ? 0 : timeframe === '10m' ? 10 * 60 * 1000 : intradayIntervalMs(getYahooInterval(timeframe));
        if (lastBar && barMs && Date.now() >= lastBar.time + barMs && price !== lastBar.close) {
          const barTime = Math.floor(Date.now() / barMs) * barMs;
          if (barTime > lastBar.time) {
            newData.push({
              time: barTime,
              open: lastBar.close,
              high: Math.max(lastBar.close, price),
              low: Math.min(lastBar.close, price),
              close: price,
              volume: 0,
            });
            return newData;
          }
        }

        if (lastBar) {
          newData[newData.length - 1] = {
            ...lastBar,
            close: price,
            high: Math.max(lastBar.high, price),
            low: Math.min(lastBar.low, price),
          };
        }
        
        return newData;
      });

      // Update position prices for current symbol
      tickRef.current.updatePositionPrices(symbol, price);

      // Check TP/SL
      tickRef.current.onTick(symbol, price);
      checkAlertsRef.current(symbol, price);
    }, includeAfterHours, (ok, message) => {
      // a price feed that stops answering must not keep showing "Live"
      setConnectionStatus(ok ? 'connected' : 'disconnected');
      setDataError(ok ? '' : message ?? '');
    });

    return unsubscribe;
  }, [symbol, timeframe, includeAfterHours]);

  // Subscribe to price updates for every other symbol we hold stock or options in.
  // Keyed by the symbol list (not the account objects, which change on every tick).
  const heldSymbols = [...new Set([
    ...account.positions.map((p) => p.symbol),
    ...account.options.map((o) => o.symbol),
    ...account.orders.filter((o) => o.status === 'pending' && o.type === 'limit').map((o) => o.symbol),
  ])].filter((s) => s !== symbol).sort().join(',');

  useEffect(() => {
    if (!heldSymbols) return;
    const unsubscribers = heldSymbols.split(',').map((held) =>
      marketData.subscribeToPrice(held, (price) => {
        tickRef.current.updatePositionPrices(held, price);
        tickRef.current.onTick(held, price);
      })
    );

    return () => {
      unsubscribers.forEach(unsub => unsub());
    };
  }, [heldSymbols]);

  // Real marks for the option contracts you hold, when the feed offers them (Moomoo); otherwise the model estimate stays
  const optionsRef = useRef(account.options);
  optionsRef.current = account.options;
  const heldContracts = account.options.map((o) => `${o.symbol}|${o.expiry}|${o.strike}|${o.type}`).join(',');
  useEffect(() => {
    if (!heldContracts) return;
    let cancelled = false;
    const poll = async () => {
      const quotes = await marketData.getOptionQuotes(heldContracts.split(','));
      if (cancelled || !quotes.length) return;
      setOptionPremiums(quotes);
      // take-profit / stop-loss of an option: real quotes only, while options trade
      if (sessionAt(Date.now()) !== 'regular') return;
      for (const o of optionsRef.current) {
        const mark = quotes.find((q) => q.key === optionKey(o))?.mark ?? 0;
        if (!(mark > 0)) continue;
        const tp = !!o.takeProfit && mark >= o.takeProfit;
        const sl = !!o.stopLoss && mark <= o.stopLoss;
        if ((tp || sl) && sellOptionByKey(optionKey(o), mark)) {
          pushToast(`${tp ? '🎯 Option take profit' : '🛑 Option stop loss'} hit`, `Sold ${o.quantity} ${o.symbol} $${o.strike} ${o.type} at $${mark.toFixed(2)}`, o.symbol);
        }
      }
    };
    void poll();
    const id = setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [heldContracts, setOptionPremiums, sellOptionByKey, pushToast]);

  // Options past their expiry are settled in cash against the closing price of that day (also ones that expired while the app was closed)
  const settling = useRef(false);
  useEffect(() => {
    const run = async () => {
      if (settling.current) return;
      settling.current = true;
      try {
        const due = new Map(optionsRef.current.filter((o) => Date.now() >= closeTime(o.expiry) + 60_000).map((o) => [`${o.symbol}|${o.expiry}`, o]));
        for (const o of due.values()) {
          const close = await marketData.getClosingPrice(o.symbol, o.expiry).catch(() => null);
          if (close === null) continue; // no closing price yet: tried again in a minute
          settleOptions(o.symbol, o.expiry, close);
          pushToast(`${o.symbol} options expired`, `Settled at the ${o.expiry} close of $${close.toFixed(2)}`, o.symbol);
        }
      } finally {
        settling.current = false;
      }
    };
    void run();
    const id = setInterval(() => void run(), 60_000);
    return () => clearInterval(id);
  }, [heldContracts, settleOptions, pushToast]);

  // Alerts on symbols other than the charted one: check them with a batched quote every 10s
  const otherAlertSymbols = [...new Set(
    alerts.filter((a) => !a.triggeredAt && a.symbol.toUpperCase() !== symbol.toUpperCase()).map((a) => a.symbol)
  )].sort().join(',');

  useEffect(() => {
    if (!otherAlertSymbols) return;
    let cancelled = false;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const { quotes } = await marketData.getQuotes(otherAlertSymbols.split(','));
        if (!cancelled) quotes.forEach((q) => checkAlertsRef.current(q.symbol, q.price));
      } catch {
        /* try again next tick */
      }
    };
    void poll();
    const id = setInterval(poll, 10_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [otherAlertSymbols]);

  // Current trading session, and regular/extended-hours price moves for the header
  useEffect(() => {
    const tick = () => setSession(sessionAt(Date.now()));
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setQuoteDetails(null);
    const load = async () => {
      try {
        const q = await marketData.getQuoteDetails(symbol);
        if (!cancelled) setQuoteDetails(q);
      } catch {
        /* header details are optional */
      }
    };
    void load();
    const id = setInterval(load, 10_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbol]);

  // Overnight context: ES and NQ futures since the 4:00 pm close, whenever the stock itself has no live session
  const wantFutures = session !== 'regular' && !tradesAroundTheClock(symbol);
  useEffect(() => {
    if (!wantFutures) {
      setFutures([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const moves = await Promise.all(
          ['ES=F', 'NQ=F'].map(async (sym) => {
            const bars = await marketData.fetchChartData(sym, '5m', '5d', true);
            return futuresMoveSinceClose(sym === 'ES=F' ? 'ES' : 'NQ', bars);
          })
        );
        if (!cancelled) setFutures(moves.filter((m): m is FuturesMove => m !== null));
      } catch {
        /* context only: leave the last values */
      }
    };
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [wantFutures]);

  // Market-wide Fear & Greed (CNN's index), refreshed every few minutes
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const fg = await marketData.getMarketFearGreed();
        if (!cancelled) {
          setMarketFearGreed(fg);
          setMarketFearGreedError('');
        }
      } catch (e) {
        if (!cancelled) setMarketFearGreedError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    const id = setInterval(load, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  // Per-symbol sentiment from the chart being viewed
  useEffect(() => {
    if (chartData.length < 50) {
      setFearGreedData(null);
      return;
    }

    const closes = chartData.map((d) => d.close);
    const volumes = chartData.map((d) => d.volume);
    const sma20 = calculateSMA(closes, 20);
    const sma50 = calculateSMA(closes, 50);
    const rsi = calculateRSI(closes);

    // Compare the last bar that has a volume against the average, so a freshly opened live bar
    // (volume 0 so far) does not read as a collapse in volume
    const withVolume = volumes.map((v, i) => ({ v, i })).filter((x) => x.v > 0);
    let volumeRatio: number | null = null;
    if (withVolume.length > 21) {
      const lastIdx = withVolume[withVolume.length - 1].i;
      const avg = withVolume.slice(-21, -1).reduce((a, b) => a + b.v, 0) / 20;
      volumeRatio = avg > 0 ? volumes[lastIdx] / avg : null;
    }

    setFearGreedData(
      calculateFearGreed(
        currentPrice || closes[closes.length - 1],
        sma20[sma20.length - 1] || closes[closes.length - 1],
        sma50[sma50.length - 1] || closes[closes.length - 1],
        rsi,
        volumeRatio,
        closes[closes.length - 1] - closes[closes.length - 2]
      )
    );
  }, [chartData, currentPrice]);

  const handleSymbolChange = useCallback((newSymbol: string) => {
    setSymbol(newSymbol);
    setStorageValue('lastViewedSymbol', newSymbol);
  }, []);

  const handleTimeframeChange = useCallback((tf: TimeFrame) => {
    setTimeframe(tf);
  }, []);

  const handleTimeRangeChange = useCallback((range: TimeRange) => {
    setTimeRange(range);
  }, []);

  const handleTPSLSet = (tpsl: TakeProfitStopLoss) => {
    // only the levels filled in change; a trailing stop goes away when a new fixed stop is set
    updateTpsl((m) => {
      const cur = m.get(tpsl.symbol);
      m.set(tpsl.symbol, { symbol: tpsl.symbol, takeProfit: tpsl.takeProfit ?? cur?.takeProfit, stopLoss: tpsl.stopLoss ?? cur?.stopLoss, trailing: tpsl.stopLoss ? undefined : cur?.trailing });
    });
    pushToast('TP/SL set', tpsl.symbol, tpsl.symbol);
  };

  const toggleRightSidebar = () => {
    const newValue = !showRightSidebar;
    setShowRightSidebar(newValue);
    setStorageValue('showRightSidebar', String(newValue));
  };

  const rightVisible = showRightSidebar && !isMobile;

  const selectTab = (t: SidebarTab) => {
    setTab(t);
    setStorageValue('sidebarTab', t);
  };

  const toggleStrip = () => {
    const next = !stripOpen;
    setStripOpen(next);
    setStorageValue('positionsStripOpen', String(next));
  };

  // On phones the bottom bar picks the view; on desktop the sidebar tabs do
  const activeTab: SidebarTab = isMobile && mobileView !== 'chart' && mobileView !== 'positions' ? mobileView : tab;
  const openSentiment = () => (isMobile ? setMobileView('sentiment') : selectTab('sentiment'));
  const showChartOnMobile = !isMobile || mobileView === 'chart';

  // Market/limit order that can carry take-profit and stop-loss levels (TradingView-style bracket)
  const placeOrderWithLevels = (order: Omit<Order, 'id' | 'status' | 'timestamp'>, tp?: number, sl?: number, trail?: TrailingStop) => {
    const long = order.side === 'buy';
    // A trailing stop starts at its distance from the entry and then follows the price
    const dist = trail ? (trail.type === 'percent' ? (order.price * trail.value) / 100 : trail.value) : 0;
    const stop = sl ?? (trail ? Math.round((long ? order.price - dist : order.price + dist) * 100) / 100 : undefined);
    if (tp !== undefined && (long ? tp <= order.price : tp >= order.price)) {
      alert(`Take profit must be ${long ? 'above' : 'below'} the entry price for a ${long ? 'long' : 'short'}`);
      return;
    }
    if (stop !== undefined && (long ? stop >= order.price : stop <= order.price)) {
      alert(`Stop loss must be ${long ? 'below' : 'above'} the entry price for a ${long ? 'long' : 'short'}`);
      return;
    }
    if (order.type === 'limit') {
      // the levels ride along with the order and arm when it fills
      placeOrder({ ...order, takeProfit: tp, stopLoss: stop, trailing: trail });
      return;
    }
    if (!placeOrder(order)) return;
    // levels belong to the position this order opened or added to, not to one it only made smaller
    if ((tp !== undefined || stop !== undefined) && Math.sign(heldQuantity(order.symbol)) === (long ? 1 : -1)) {
      updateTpsl((m) => m.set(order.symbol, { symbol: order.symbol, takeProfit: tp, stopLoss: stop, trailing: trail }));
    }
  };

  // Turn trailing on for the open position (keeping the current stop distance) or off
  const toggleTrail = () => {
    const pos = account.positions.find((p) => p.symbol === symbol);
    if (!pos) return;
    updateTpsl((m) => {
      const cur = m.get(symbol) ?? { symbol };
      if (cur.trailing) {
        m.set(symbol, { ...cur, trailing: undefined });
        return;
      }
      const px = currentPrice || pos.currentPrice;
      const gap = cur.stopLoss ? Math.abs(px - cur.stopLoss) : px * 0.01;
      const dist = Math.max(0.01, Math.round(gap * 100) / 100);
      const short = pos.quantity < 0;
      m.set(symbol, { ...cur, stopLoss: cur.stopLoss ?? Math.round((short ? px + dist : px - dist) * 100) / 100, trailing: { type: 'amount', value: dist } });
    });
  };

  // Air gap scanner: keeps running in the background whichever tab is open, and raises alerts
  const gapToasts = useRef<GapAlert[]>([]);
  const gapToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gap = useAirGapScanner({
    watchlist: readWatchlistSymbols(),
    onAlert: (a) => {
      // a first scan can raise dozens at once: toast the first few, then one summary (every alert is still on the board)
      gapToasts.current.push(a);
      if (gapToastTimer.current) return;
      gapToastTimer.current = setTimeout(() => {
        const list = gapToasts.current.splice(0);
        gapToastTimer.current = null;
        const one = (x: GapAlert) =>
          pushToast(
            x.type === 'entry' ? `↕ Air gap ${x.side === 'long' ? 'long' : 'short'}: ${x.symbol}` : `🎯 Air gap target hit: ${x.symbol}`,
            x.type === 'entry' ? `Entry $${x.entry.toFixed(2)} → ${x.targetLabel} $${x.target.toFixed(2)} (${x.roomAtr.toFixed(1)} ATR of room)` : `Reached $${x.target.toFixed(2)} (${x.targetLabel})`,
            x.symbol
          );
        list.slice(0, 3).forEach(one);
        if (list.length > 3) pushToast(`↕ ${list.length - 3} more air gap alerts`, 'See the Alerts board in the AirGap tab', list[3].symbol);
      }, 6000);
    },
  });

  // stays open when the page reloads under it
  const [gapDashOpen, setGapDashOpenState] = useState(() => sessionStorage.getItem('airGapDashOpen') === '1');
  const setGapDashOpen = (open: boolean) => {
    setGapDashOpenState(open);
    if (open) sessionStorage.setItem('airGapDashOpen', '1');
    else sessionStorage.removeItem('airGapDashOpen');
  };

  // workspace layout (computers): which arrangement, locked or not, and a counter that resets it to the default
  const [wsPreset, setWsPresetState] = useState<WsPreset>(() => {
    try {
      const v = localStorage.getItem('wsPreset');
      return v === 'chart' || v === 'wide' ? v : 'standard';
    } catch {
      return 'standard';
    }
  });
  const setWsPreset = (p: WsPreset) => {
    setWsPresetState(p);
    try {
      localStorage.setItem('wsPreset', p);
    } catch {
      /* storage unavailable */
    }
  };
  const [wsLocked, setWsLockedState] = useState(() => {
    try {
      return localStorage.getItem('wsLocked') === '1';
    } catch {
      return false;
    }
  });
  const setWsLocked = (v: boolean) => {
    setWsLockedState(v);
    try {
      localStorage.setItem('wsLocked', v ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  };
  const [wsReset, setWsReset] = useState(0);
  const useWs = !isMobile;
  // the chart tools (Indicators, Alerts, Style, Plan ...) are buttons of the side menu on a computer
  const [chartCmd, setChartCmd] = useState<ChartUiCommand>({ id: 'indicators', n: 0 });
  const [chartUi, setChartUi] = useState<ChartUiState | null>(null);

  const bot = useOrbBot({ equity: account.totalValue, cash: available, positions: account.positions, pushToast, place: placeOrderWithLevels });

  const setLevel = (sym: string, kind: 'takeProfit' | 'stopLoss', price?: number) =>
    updateTpsl((m) => {
      const cur = m.get(sym) ?? { symbol: sym };
      const next = { ...cur, [kind]: price };
      if (next.takeProfit === undefined && next.stopLoss === undefined) m.delete(sym);
      else m.set(sym, next);
    });

  const closePosition = (sym: string, quantity: number, price: number) =>
    placeOrder({ symbol: sym, type: 'market', side: quantity < 0 ? 'buy' : 'sell', quantity: Math.abs(quantity), price });

  const tabContent = (
    <>
      {activeTab === 'watchlist' && <Watchlist activeSymbol={symbol} onSelect={(s) => { handleSymbolChange(s); if (isMobile) setMobileView('chart'); }} />}
      {activeTab === 'scanner' && <Scanner activeSymbol={symbol} onSelect={(s) => { handleSymbolChange(s); if (isMobile) setMobileView('chart'); }} />}
      {activeTab === 'heatmap' && <HeatMap onSelect={(s) => { handleSymbolChange(s); if (isMobile) setMobileView('chart'); }} />}
      {activeTab === 'gatekeeper' && <Gatekeeper />}
      {activeTab === 'backtest' && <Backtest />}
      {activeTab === 'airgaps' && (
        <AirGaps
          settings={gap.settings}
          update={gap.update}
          ranked={gap.ranked}
          setupCount={Object.keys(gap.setups).length}
          progress={gap.progress}
          stalled={gap.stalled}
          dataAsOf={Object.values(gap.setups).reduce((m, s) => Math.max(m, s.asOf), 0)}
          updatedAt={gap.updatedAt}
          board={gap.board}
          curls={gap.curls}
          clearBoard={gap.clearBoard}
          russell={gap.russell}
          listInfo={gap.listInfo}
          setRussell={gap.setRussell}
          activeSymbol={symbol}
          onSelect={(s) => { handleSymbolChange(s); if (isMobile) setMobileView('chart'); }}
          onOpenDashboard={() => setGapDashOpen(true)}
        />
      )}
      {activeTab === 'politicians' && <Politicians activeSymbol={symbol} onSelect={(s) => { handleSymbolChange(s); if (isMobile) setMobileView('chart'); }} />}
      {activeTab === 'bots' && <BotLab activeSymbol={symbol} config={bot.config} setConfig={bot.setConfig} status={bot.status} equity={account.totalValue} />}
      {activeTab === 'trade' && (
        <>
          <TradingPanel key={symbol} symbol={symbol} currentPrice={currentPrice} balance={available} held={account.positions.find((p) => p.symbol === symbol)?.quantity ?? 0} onPlaceOrder={placeOrderWithLevels} />
          <TPSLPanel positions={account.positions} onSet={handleTPSLSet} />
        </>
      )}
      {activeTab === 'options' && (
        <OptionsPanel
          symbol={symbol}
          currentPrice={currentPrice}
          balance={available}
          chartData={dataSymbol === symbol ? chartData : NO_DATA}
          chartLabel={`${timeframe} · ${timeRange}`}
          onBuyOption={buyOption}
        />
      )}
      {activeTab === 'sentiment' && (
        <FearGreedIndicator symbol={symbol} market={marketFearGreed} marketError={marketFearGreedError} ticker={fearGreedData} />
      )}
    </>
  );

  // The pieces of the screen. On a computer they are panels of a draggable workspace; on a phone they keep the stacked layout.
  const chartAreaNode = (
          <div className="chart-area">
            <div className={`chart-header ${isMobile && !headerMore && connectionStatus !== 'disconnected' ? 'brief' : ''}`}>
              <div className="symbol-info">
                <div className="symbol-id">
                  <TickerLogo symbol={symbol} size={34} />
                  <div>
                    <h2>{symbol}</h2>
                    <FullName symbol={symbol} fallback={quoteDetails?.name} className="sym-name" />
                  </div>
                </div>
                <div className="price-display">
                  <span className="current-price">{currentPrice > 0 ? `$${currentPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}</span>
                  {!!quoteDetails?.previousClose && currentPrice > 0 && (() => {
                    // the day's move, against the previous close
                    const chg = currentPrice - quoteDetails.previousClose;
                    return <span className={`day-change ${chg >= 0 ? 'up' : 'down'}`} title={`Previous close $${quoteDetails.previousClose.toFixed(2)}`}>{fmtMove(chg, (chg / quoteDetails.previousClose) * 100)}</span>;
                  })()}
                </div>
                <span className="session-badge" style={{ color: SESSION_COLOR[session], borderColor: SESSION_COLOR[session] }}>
                  <i style={{ background: SESSION_COLOR[session] }} />
                  {SESSION_LABEL[session]}
                </span>
                {rangeNote && (
                  <span className="range-note" title="The range you picked is too short for this candle size, so it was lengthened">
                    {rangeNote}
                  </span>
                )}
                {isMobile && (
                  <button type="button" className="header-more" aria-expanded={headerMore} onClick={() => { setHeaderMore(!headerMore); setStorageValue('headerMore', String(!headerMore)); }}>
                    {headerMore ? 'Less ▴' : 'Details ▾'}
                  </button>
                )}
              </div>
              <SessionMoves quote={quoteDetails} />
              <LateDayChip symbol={symbol} />
            {wantFutures && futures.length > 0 && (
              <div
                className="futures-context"
                title="Stocks have no price between 8:00 pm and 4:00 am New York time on our data feed. Index futures trade nearly around the clock, so this shows how the market has moved since the 4:00 pm close. It is context, not this stock's price."
              >
                <span className="fc-label">🌙 Futures since 4 pm</span>
                {futures.map((f) => (
                  <span key={f.symbol} className={`fc-move ${f.change >= 0 ? 'up' : 'down'}`}>
                    {f.symbol} {f.change >= 0 ? '+' : '-'}{Math.abs(f.change * 100).toFixed(2)}%
                  </span>
                ))}
              </div>
            )}
              <div className="bid-ask-display">
                {/* the feed's own bid and ask, or nothing: never made up from the price */}
                {!!quoteDetails?.bid && !!quoteDetails?.ask && (
                  <>
                    <div className="bid-price">
                      <span className="label">Bid</span>
                      <span className="value">${quoteDetails.bid.toFixed(2)}</span>
                    </div>
                    <div className="ask-price">
                      <span className="label">Ask</span>
                      <span className="value">${quoteDetails.ask.toFixed(2)}</span>
                    </div>
                  </>
                )}
                <div className="after-hours-toggle">
                  <label>
                    <input
                      type="checkbox"
                      checked={includeAfterHours}
                      onChange={(e) => setIncludeAfterHours(e.target.checked)}
                    />
                    <span>Extended hours</span>
                  </label>
                </div>
                <div className={`connection-status ${connectionStatus}`}>
                  <span className="status-dot"></span>
                  <span className="status-text">
                    {connectionStatus === 'connected' ? `Live${quoteDetails?.source ? ` · ${quoteDetails.source === 'moomoo' ? 'Moomoo' : quoteDetails.source === 'moomoo-implied' ? 'Moomoo, implied from options' : quoteDetails.source === 'schwab' ? (quoteDetails.overlay ? `Schwab + ${quoteDetails.overlay} overnight` : 'Schwab') : 'Yahoo'}` : ''}` :
                     connectionStatus === 'connecting' ? 'Connecting...' :
                     `Disconnected${dataError ? ` - ${dataError}` : ''}`}
                  </span>
                </div>
                {chartSource && (
                  <div
                    className={`data-source ${chartSource.includes('moomoo') || chartSource.startsWith('schwab') || chartSource === 'live price' ? 'moomoo' : 'yahoo'}`}
                    title={chartSource === 'live price' ? 'Second candles are built in the app from the live price feed, starting when you opened this timeframe' : chartSource === 'schwab+futures' ? 'Index candles from Schwab; after-hours and overnight candles are the futures, shifted to line up with the index close' : chartSource === 'schwab' ? 'Index candles come from Schwab' : chartSource === 'moomoo' ? 'Candles come from your Moomoo OpenD' : chartSource === 'moomoo+yahoo' ? 'Newest candles from Moomoo, older history from Yahoo' : 'Candles come from Yahoo Finance (delayed)'}
                  >
                    Candles: {chartSource === 'schwab+futures' ? 'Schwab + futures overnight' : chartSource === 'schwab' ? 'Schwab' : chartSource === 'moomoo' ? 'Moomoo' : chartSource === 'moomoo+yahoo' ? 'Moomoo + Yahoo history' : chartSource === 'live price' ? 'built from the live price' : 'Yahoo (delayed)'}
                  </div>
                )}
              </div>
            </div>

            <ErrorBoundary label="the chart" resetKey={symbol} settingsKeys={['cloudConfig', 'autoChart', 'customIndicators']}>
            <TradingChart
              key={symbol}
              hideToolbar={useWs}
              uiCommand={chartCmd}
              onUiState={setChartUi}
              symbol={symbol}
              timeframe={timeframe}
              data={dataSymbol === symbol ? chartData : NO_DATA}
              onPriceUpdate={setCurrentPrice}
              includeAfterHours={includeAfterHours}
              alerts={alerts}
              position={account.positions.find((p) => p.symbol === symbol)}
              tpsl={tpslSettings.get(symbol)}
              onSetLevel={(kind, price) => setLevel(symbol, kind, price)}
              onToggleTrail={toggleTrail}
              previousClose={quoteDetails?.previousClose ?? null}
              equity={account.totalValue}
              cash={available}
              onPlacePlan={placeOrderWithLevels}
              onClosePosition={(qty) => {
                const pos = account.positions.find((p) => p.symbol === symbol);
                if (pos) closePosition(symbol, pos.quantity < 0 ? -qty : qty, currentPrice || pos.currentPrice);
              }}
              onReversePosition={() => {
                const pos = account.positions.find((p) => p.symbol === symbol);
                if (!pos) return;
                const px = currentPrice || pos.currentPrice;
                updateTpsl((m) => m.delete(symbol));
                placeOrder({ symbol, type: 'market', side: pos.quantity < 0 ? 'buy' : 'sell', quantity: Math.abs(pos.quantity) * 2, price: px });
              }}
              onAddAlert={(price) => addAlert(symbol, price, currentPrice)}
              onMoveAlert={(id, price) => moveAlert(id, price, currentPrice)}
              onRemoveAlert={removeAlert}
              onClearTriggeredAlerts={clearTriggered}
              onSelectSymbol={handleSymbolChange}
            />
            </ErrorBoundary>
          </div>
  );
  const holdings = account.positions.length + account.options.length;
  const showMobile = (view: typeof mobileView) => {
    setMobileView(view);
    window.scrollTo(0, 0);
  };
  const navButton = (id: SidebarTab) => (
    <button key={id} type="button" className={mobileView === id ? 'active' : ''} onClick={() => showMobile(id)}>
      <span className="tab-icon"><Icon name={id} size={20} /></span>{TAB_META.find((t) => t.id === id)?.label}
    </button>
  );
  // on a phone the line under the chart opens the Positions screen
  const positionsPage = isMobile && mobileView === 'positions';
  const stripNode = (
          <PositionsStrip
            account={account}
            page={positionsPage}
            open={!isMobile && stripOpen}
            onToggle={isMobile ? () => showMobile('positions') : toggleStrip}
            onSelectSymbol={(s) => { handleSymbolChange(s); if (isMobile) setMobileView('chart'); }}
            onClosePosition={closePosition}
            onCancelOrder={cancelOrder}
            onSellOption={sellOption}
            onOptionLevels={setOptionLevels}
            onBuyMore={(sym, quantity, price) => placeOrder({ symbol: sym, type: 'market', side: 'buy', quantity, price })}
            onBuyOption={buyOption}
            onClearHistory={clearClosedTrades}
          />
  );
  const sidebarInner = (
    <>
      {!isMobile && !useWs && <SidebarTabs active={tab} onChange={selectTab} onCollapse={toggleRightSidebar} />}
      <div className="sidebar-content">
        <ErrorBoundary label="this panel" resetKey={`${symbol}-${activeTab}`}>{tabContent}</ErrorBoundary>
      </div>
    </>
  );
  const sidebarNode = <div className="right-sidebar">{sidebarInner}</div>;

  return (
    <div className="app">
      <Navbar
        symbol={symbol}
        timeframe={timeframe}
        timeRange={timeRange}
        onSymbolChange={handleSymbolChange}
        onTimeframeChange={handleTimeframeChange}
        onTimeRangeChange={handleTimeRangeChange}
      >
        <div className="navbar-widgets">
          <SymbolScoreChip symbol={symbol} data={dataSymbol === symbol ? fearGreedData : null} onClick={openSentiment} />
          <PortfolioBar account={account} available={available} onReset={resetAccount} />
          {bridgeMode && <ConnectButton />}
          <SchwabButton />
          {<LayoutMenu showLayout={!isMobile} preset={wsPreset} onPreset={setWsPreset} locked={wsLocked} onLock={setWsLocked} onReset={() => setWsReset((n) => n + 1)} />}
          {cloudOn && <Suspense fallback={null}><AccountMenu /></Suspense>}
        </div>
      </Navbar>

      <div className="app-body">
      {useWs && <LeftNav active={tab} onSelect={selectTab} airGapAlerts={gap.board.length} onOpenDashboard={() => setGapDashOpen(true)} chartUi={chartUi} onChartTool={(id) => setChartCmd((c) => ({ id, n: c.n + 1 }))} />}
      <div className={`main-content ${useWs ? 'ws-mode' : ''}`}>
        {useWs ? (
          <Workspace
            storageKey={`appGrid:${wsPreset}`}
            panels={[
              { id: 'chart', title: 'Chart', min: { w: 4, h: 8 }, fixed: true, node: chartAreaNode },
              { id: 'positions', title: 'Positions · Orders · Stats', min: { w: 3, h: 2 }, collapsedH: stripOpen ? undefined : 2, openMinH: 6, node: stripNode },
              { id: 'sidebar', title: TAB_META.find((t) => t.id === tab)?.label ?? 'Panel', min: { w: 2, h: 6 }, node: sidebarNode },
              { id: 'trade', title: 'Quick trade', min: { w: 2, h: 3 }, openMinH: 6, node: <QuickTrade key={symbol} symbol={symbol} currentPrice={currentPrice} onPlaceOrder={placeOrderWithLevels} /> },
            ]}
            defaults={WS_DEFAULTS[wsPreset]}
            rows={WS_ROWS}
            locked={wsLocked}
            resetToken={wsReset}
          />
        ) : (
          <>
            <div className="center-column" style={showChartOnMobile ? undefined : { display: 'none' }}>
              {chartAreaNode}
              {!positionsPage && stripNode}
            </div>

            {positionsPage && <div className="right-sidebar">{stripNode}</div>}
            {(isMobile ? mobileView !== 'chart' && !positionsPage : rightVisible) && (
              <div className="right-sidebar">
                {sidebarInner}
                {!isMobile && <QuickTrade key={symbol} symbol={symbol} currentPrice={currentPrice} onPlaceOrder={placeOrderWithLevels} />}
              </div>
            )}

            {!rightVisible && !isMobile && (
              <button className="sidebar-toggle-collapsed right" onClick={toggleRightSidebar} title="Show sidebar">
                ◀
              </button>
            )}
          </>
        )}
      </div>
      </div>

      {gapDashOpen && (
        <AirGapDashboard
          settings={gap.settings}
          update={gap.update}
          ranked={gap.ranked}
          setups={gap.setups}
          progress={gap.progress}
          stalled={gap.stalled}
          updatedAt={gap.updatedAt}
          dataAsOf={Object.values(gap.setups).reduce((m, s) => Math.max(m, s.asOf), 0)}
          breadth={gap.breadth}
          marketBias={gap.marketBias}
          curls={gap.curls}
          board={gap.board}
          clearBoard={gap.clearBoard}
          listInfo={gap.listInfo}
          russell={gap.russell}
          onSelect={(s) => { handleSymbolChange(s); setGapDashOpen(false); if (isMobile) setMobileView('chart'); }}
          onClose={() => setGapDashOpen(false)}
        />
      )}
      <Toasts toasts={toasts} onDismiss={dismissToast} onSelectSymbol={handleSymbolChange} />

      {isMobile && (
        <nav className="mobile-nav" ref={navRef} aria-label="Sections">
          <button type="button" className={mobileView === 'chart' ? 'active' : ''} onClick={() => showMobile('chart')}>
            <span className="tab-icon"><Icon name="chart" size={20} /></span>Chart
          </button>
          <button type="button" className={mobileView === 'positions' ? 'active' : ''} onClick={() => showMobile('positions')} aria-label={`Positions, ${holdings} open`}>
            <span className="tab-icon"><Icon name="account" size={20} />{holdings > 0 && <b className="nav-count">{holdings}</b>}</span>Positions
          </button>
          {NAV_ORDER.map((id) => navButton(id))}
        </nav>
      )}
    </div>
  );
}

export default App;
