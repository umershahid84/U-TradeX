export interface Ticker {
  symbol: string;
  price: number;
  change: number;
  changePercent: number;
}

export interface Order {
  id: string;
  symbol: string;
  type: 'market' | 'limit';
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  status: 'pending' | 'filled' | 'cancelled';
  timestamp: number;
  /** Bracket levels carried by a limit order; they become the position's TP/SL when it fills */
  takeProfit?: number;
  stopLoss?: number;
  trailing?: TrailingStop;
  /** Set on fills that close (part of) a position: the entry it closed against and the profit locked in */
  entryPrice?: number;
  realizedPnl?: number;
  /** Present when this record is the sale of an option contract (symbol is the underlying, prices are per share) */
  option?: { type: 'call' | 'put'; strike: number; expiry: string };
  /** On a filled limit order: the limit that was asked for and when it was placed (price and timestamp are the fill's) */
  limitPrice?: number;
  placedAt?: number;
  /** Set when an option left the account because it expired, not because it was sold */
  note?: 'expired';
}

/** A stop that follows the price: it only ever moves in the profitable direction */
export interface TrailingStop {
  type: 'percent' | 'amount';
  value: number;
}

export interface Position {
  symbol: string;
  quantity: number;
  avgPrice: number;
  currentPrice: number;
  pnl: number;
  pnlPercent: number;
  /** When the position was opened (reset if it flips direction) */
  openedAt?: number;
}

/** One closing fill: what was closed, at what entry and exit, and the profit or loss it locked in */
export interface ClosedTrade {
  id: string;
  symbol: string;
  kind: 'stock' | 'option';
  side: 'long' | 'short';
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  pnlPct: number | null;
  openedAt?: number;
  closedAt: number;
  option?: { type: 'call' | 'put'; strike: number; expiry: string };
}

export interface OptionContract {
  symbol: string;
  type: 'call' | 'put';
  strike: number;
  expiry: string;
  premium: number;
  quantity: number;
  /** Implied volatility when bought, used to estimate the current value */
  impliedVolatility?: number;
  /** Latest estimated value per share; falls back to the purchase premium */
  currentPremium?: number;
  /** When currentPremium last came from a real quote (otherwise it is a model estimate) */
  quotedAt?: number;
  openedAt?: number;
  /** Sell all contracts when the option's own price reaches one of these */
  takeProfit?: number;
  stopLoss?: number;
}

export interface PaperTradingAccount {
  balance: number;
  initialBalance: number;
  positions: Position[];
  orders: Order[];
  options: OptionContract[];
  /** History of closed positions (kept across reloads) */
  closedTrades: ClosedTrade[];
  totalValue: number;
  pnl: number;
  pnlPercent: number;
  /** Goes up by one with every trade or edit (not with price changes), to tell which copy of the account is newer */
  rev?: number;
}

export interface TakeProfitStopLoss {
  symbol: string;
  takeProfit?: number;
  stopLoss?: number;
  /** When set, stopLoss trails the price by this distance */
  trailing?: TrailingStop;
}

export interface FearGreedData {
  value: number; // 0-100
  level: 'extreme fear' | 'fear' | 'neutral' | 'greed' | 'extreme greed';
  signal: 'STRONG BUY' | 'BUY' | 'HOLD' | 'SELL' | 'STRONG SELL';
  oversold: boolean;
  overbought: boolean;
}

export interface MarketFearGreed {
  score: number; // 0-100
  rating: string;
  previousClose: number | null;
  previousWeek: number | null;
  previousMonth: number | null;
  previousYear: number | null;
  updated: string;
  /** 'cnn' is CNN's published index; 'estimate' is a rougher stand-in when CNN is unreachable */
  source: 'cnn' | 'estimate';
  components: { name: string; score: number; rating: string }[];
}

export type TimeFrame = '1s' | '5s' | '10s' | '15s' | '30s' | '1m' | '2m' | '5m' | '10m' | '15m' | '30m' | '1h' | '4h' | 'D' | 'W' | 'M' | '1Q' | '1Y';
export type TimeRange = '1D' | '5D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | '5Y' | 'MAX';

export interface ChartData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Indicator {
  id: string;
  name: string;
  type: string;
  visible: boolean;
  settings: Record<string, any>;
}

export type CustomIndicatorLanguage = 'pine' | 'js';

export interface CustomIndicator {
  id: string;
  name: string;
  language: CustomIndicatorLanguage;
  /** Pine Script source, or a JavaScript expression returning an array (language 'js') */
  source: string;
  /** Line colour / width, used by JavaScript indicators (Pine scripts set their own) */
  color: string;
  lineWidth: number;
  enabled: boolean;
  /** Overrides for Pine input() values, keyed by input id */
  inputValues?: Record<string, number | boolean | string>;
}

export interface CustomIndicatorStatus {
  error?: string;
  errorLine?: number;
  warnings: string[];
  inputs: import('../pine').PineInput[];
  /** Tables the script drew (table.new / table.cell) */
  tables?: import('../pine').PineTable[];
}

export interface PriceAlert {
  id: string;
  symbol: string;
  price: number;
  /** Fires when the price rises to the level ('above') or falls to it ('below') */
  direction: 'above' | 'below';
  createdAt: number;
  triggeredAt?: number;
  triggeredPrice?: number;
}

export interface Toast {
  id: string;
  title: string;
  body: string;
  symbol?: string;
}
