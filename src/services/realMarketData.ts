import { rememberName } from '../utils/symbolInfo';
import axios from 'axios';
import { apiTarget } from '../cloud/bridge';
import { ChartData, MarketFearGreed } from '../types';
import { closeTime } from '../utils/marketCalendar';
import { etClock } from '../utils/lateDay';

// Free API endpoints for real market data
// Using Yahoo Finance API (via query1.finance.yahoo.com)
// This is a free public API that doesn't require an API key

/** Who a price or candle came from */
export type DataSource = 'moomoo' | 'schwab' | 'yahoo';
export const sourceLabel = (s: DataSource): string => (s === 'moomoo' ? 'Moomoo' : s === 'schwab' ? 'Schwab' : 'Yahoo');

export interface OptionChainData {
  strike: number;
  lastPrice: number;
  bid: number;
  ask: number;
  volume: number;
  openInterest: number;
  impliedVolatility: number;
  inTheMoney: boolean;
  /** Moomoo's own Greeks for the contract (absent from Yahoo) */
  delta?: number;
  gamma?: number;
  vega?: number;
}

export interface QuoteDetails {
  /** Company or index name when the feed gave one */
  name?: string;
  price: number;
  /** When the price was made (ms) */
  timestamp?: number;
  marketState: string;
  regularPrice: number | null;
  regularChange: number | null;
  regularChangePercent: number | null;
  previousClose: number | null;
  /** Best bid and ask, when the feed gives them */
  bid?: number | null;
  ask?: number | null;
  preMarketPrice: number | null;
  preMarketChange: number | null;
  preMarketChangePercent: number | null;
  postMarketPrice: number | null;
  postMarketChange: number | null;
  postMarketChangePercent: number | null;
  /** Overnight session (8 pm to 4 am ET); only provided by the Moomoo feed */
  overnightPrice?: number | null;
  overnightChange?: number | null;
  overnightChangePercent?: number | null;
  /** Where the quote came from */
  source?: 'moomoo' | 'yahoo' | 'moomoo-implied' | 'schwab';
  /** Set when the price outside regular hours is a futures contract's move rebased onto the index ("ES futures") */
  overlay?: string;
}

export interface WatchQuote {
  symbol: string;
  name: string;
  price: number;
  change: number | null;
  changePercent: number | null;
  marketState: string;
  preMarketPrice: number | null;
  preMarketChangePercent: number | null;
  postMarketPrice: number | null;
  postMarketChangePercent: number | null;
  overnightPrice?: number | null;
  overnightChangePercent?: number | null;
  source?: DataSource;
}

export interface ScanRow {
  symbol: string;
  name: string;
  price: number;
  prevClose: number | null;
  gapPct: number | null;
  dayPct: number | null;
  volumeRatio: number | null;
  volume: number | null;
  session: string;
  source: DataSource;
}

export interface OptionChain {
  calls: OptionChainData[];
  puts: OptionChainData[];
  expirationDate: string;
  /** The underlying's level when the server worked it out (an index OpenD gives no price for) */
  spot?: number;
}

export class RealMarketDataService {
  private static instance: RealMarketDataService;
  private priceCache: Map<string, number> = new Map();
  private static readonly PRICE_POLL_INTERVAL_MS = 1000; // Polling interval for price updates

  private constructor() {}

  static getInstance(): RealMarketDataService {
    if (!RealMarketDataService.instance) {
      RealMarketDataService.instance = new RealMarketDataService();
    }
    return RealMarketDataService.instance;
  }

  // Normalize symbol for Yahoo Finance API
  // SPX -> ^GSPC (S&P 500 Index)
  // ES -> ES=F (E-mini S&P 500 Futures)
  // NQ -> NQ=F (E-mini NASDAQ-100 Futures)
  private normalizeSymbol(symbol: string): string {
    const symbolMap: Record<string, string> = {
      // Indices
      'SPX': '^GSPC',
      'SPY': 'SPY',
      'QQQ': 'QQQ',
      'DIA': 'DIA',
      'IWM': 'IWM',
      'VIX': '^VIX',
      'DJI': '^DJI',
      'IXIC': '^IXIC',
      'RUT': '^RUT',
      'NDX': '^NDX',
      
      // Futures
      'ES': 'ES=F',   // E-mini S&P 500
      'NQ': 'NQ=F',   // E-mini NASDAQ-100
      'YM': 'YM=F',   // E-mini Dow
      'RTY': 'RTY=F', // E-mini Russell 2000
      'GC': 'GC=F',   // Gold Futures
      'SI': 'SI=F',   // Silver Futures
      'CL': 'CL=F',   // Crude Oil Futures
      'NG': 'NG=F',   // Natural Gas Futures
      'ZB': 'ZB=F',   // 30-Year T-Bond Futures
      'ZN': 'ZN=F',   // 10-Year T-Note Futures
    };
    
    const upperSymbol = symbol.toUpperCase();
    return symbolMap[upperSymbol] || symbol;
  }


  // Market data comes from the /api serverless functions (api/_lib/market.ts), served by
  // Vercel in production and by Vite in dev. Browsers cannot call Yahoo directly.
  private async apiGet<T>(path: string, params: Record<string, string>, timeout = 15000, retried = false): Promise<T> {
    try {
      const { url, headers } = apiTarget(path);
      const response = await axios.get<T>(url, { params, timeout, headers });
      if (!response.data || typeof response.data !== 'object') {
        throw new Error('Market data server is not running (try again shortly)');
      }
      return response.data;
    } catch (error) {
      // no answer at all (a stalled connection or a timeout): one more try before giving up
      if (axios.isAxiosError(error) && !error.response && !retried) {
        await new Promise((r) => setTimeout(r, 400));
        return this.apiGet<T>(path, params, timeout, true);
      }
      if (axios.isAxiosError(error)) {
        const detail = error.response?.data?.error;
        throw new Error(detail || 'Market data server unreachable (try again shortly)');
      }
      throw error;
    }
  }

  // Fetch real historical data from Yahoo Finance
  async fetchChartData(
    symbol: string,
    interval: string = '5m',
    range: string = '1d',
    includePrePost: boolean = false,
    /** Skip Moomoo for this request (scans must not use up its limited subscriptions) */
    yahooOnly: boolean = false,
    /** Fail instead of falling back to Yahoo */
    moomooOnly: boolean = false
  ): Promise<ChartData[]> {
    const data = await this.apiGet<{ bars: ChartData[] }>('chart', {
      symbol: this.normalizeSymbol(symbol),
      interval,
      range,
      prepost: String(includePrePost),
      ...(yahooOnly ? { yahoo: '1' } : {}),
      ...(moomooOnly ? { source: 'moomoo' } : {}),
    }, 40000, true);

    if (!Array.isArray(data.bars) || data.bars.length === 0) {
      throw new Error(`No market data returned for ${symbol}`);
    }
    // the chart library rejects candles that are out of order or repeated: whatever the source sent, make them strictly ascending
    data.bars.sort((a, b) => a.time - b.time);
    data.bars = data.bars.filter((b, i, arr) => i === 0 || b.time !== arr[i - 1].time);

    this.priceCache.set(symbol, data.bars[data.bars.length - 1].close);
    // where the candles came from: 'moomoo', 'moomoo+yahoo' (Moomoo live, Yahoo for older history) or 'yahoo'
    if (!yahooOnly) this.lastChartSource = typeof (data as any).source === 'string' ? (data as any).source : 'yahoo';
    return data.bars;
  }

  /** Candles and where they came from: 'moomoo' when Moomoo's live candles are laid over Yahoo's history */
  async fetchChartWithSource(
    symbol: string,
    interval: string,
    range: string,
    includePrePost: boolean,
    /** 'yahoo' skips Moomoo (a full scan); 'scan' lets Moomoo serve a limited number of symbols */
    mode: 'yahoo' | 'scan'
  ): Promise<{ bars: ChartData[]; source: DataSource }> {
    const data = await this.apiGet<{ bars: ChartData[]; source?: string }>('chart', {
      symbol: this.normalizeSymbol(symbol),
      interval,
      range,
      prepost: String(includePrePost),
      ...(mode === 'yahoo' ? { yahoo: '1' } : { scan: '1' }),
    });
    if (!Array.isArray(data.bars) || data.bars.length === 0) throw new Error(`No market data returned for ${symbol}`);
    return { bars: data.bars, source: data.source?.includes('moomoo') ? 'moomoo' : data.source?.startsWith('schwab') ? 'schwab' : 'yahoo' };
  }

  // Get current quote for a symbol. Throws if no live price could be fetched
  // (callers keep showing the last known real price instead of a made-up one).
  async getCurrentPrice(symbol: string, includePrePost: boolean = true): Promise<number> {
    // an index priced from its options needs a few requests the first time: allow for it
    const slow = /^\^|^\.|^(SPX|NDX|XSP)$/i.test(symbol.trim());
    const data = await this.apiGet<{ price: number }>('quote', {
      symbol: this.normalizeSymbol(symbol),
      prepost: String(includePrePost),
    }, slow ? 30000 : 8000);

    if (!data.price || data.price <= 0) {
      throw new Error(`No live price for ${symbol}`);
    }
    this.priceCache.set(symbol, data.price);
    return data.price;
  }

  // Latest quotes for a list of symbols in one request. Symbols are returned as the user typed
  // them (e.g. SPX) even though Yahoo is asked for its own form (^GSPC).
  async getQuotes(symbols: string[]): Promise<{ quotes: WatchQuote[]; missing: string[] }> {
    const toYahoo = new Map(symbols.map((s) => [this.normalizeSymbol(s).toUpperCase(), s]));
    const data = await this.apiGet<{ quotes: WatchQuote[]; missing: string[] }>(
      'quotes',
      { symbols: [...toYahoo.keys()].join(',') },
      10000
    );
    return {
      quotes: data.quotes.map((q) => ({ ...q, symbol: toYahoo.get(q.symbol.toUpperCase()) ?? q.symbol })),
      missing: data.missing.map((m) => toYahoo.get(m.toUpperCase()) ?? m),
    };
  }

  // Regular-session close plus pre-market / after-hours moves for the header
  async getQuoteDetails(symbol: string): Promise<QuoteDetails> {
    const q = await this.apiGet<QuoteDetails>('quote', { symbol: this.normalizeSymbol(symbol), prepost: 'true', book: '1' }, 8000);
    rememberName(symbol, q.name);
    return q;
  }

  /** The regular-session closing price of a symbol on a New York date, or null when the data does not show it yet */
  async getClosingPrice(symbol: string, date: string): Promise<number | null> {
    const end = closeTime(date);
    if (Date.now() - end < 4 * 86_400_000) {
      const bars = await this.fetchChartData(symbol, '5m', '5d', false).catch(() => [] as ChartData[]);
      const last = bars.filter((b) => b.time < end && b.time >= end - 30 * 60_000).pop();
      if (last) return last.close;
    }
    const age = (Date.now() - end) / 86_400_000;
    const daily = await this.fetchChartData(symbol, '1d', age < 150 ? '6mo' : age < 700 ? '2y' : '5y', false);
    const bar = daily.find((b) => (b.time % 86_400_000 === 0 ? new Date(b.time).toISOString().slice(0, 10) : etClock(b.time).date) === date);
    return bar && age > 0.2 ? bar.close : null;
  }

  // Market-wide Fear & Greed index (CNN's, or an estimate if CNN is unreachable)
  async getMarketFearGreed(): Promise<MarketFearGreed> {
    return this.apiGet<MarketFearGreed>('feargreed', {}, 15000);
  }

  /** Where the last options chain came from */
  lastOptionsSource: 'moomoo' | 'yahoo' | 'schwab' | '' = '';
  lastChartSource: string = '';

  // Fetch real options chain data
  async fetchOptionsChain(symbol: string, expirationDate?: string, moomooOnly = false): Promise<OptionChain[]> {
    // errors propagate so the options panel can show why (rather than an empty list)
    const params: Record<string, string> = { symbol: this.normalizeSymbol(symbol) };
    if (expirationDate) params.date = expirationDate;
    if (moomooOnly) params.source = 'moomoo';
    // the server may have to wait for OpenD's request limits (10 option chains per 30 seconds): allow for that
    const data = await this.apiGet<{ chains: OptionChain[]; source?: string }>('options', params, 60000, true);
    this.lastOptionsSource = data.source === 'moomoo' ? 'moomoo' : data.source === 'schwab' ? 'schwab' : 'yahoo';
    return data.chains ?? [];
  }

  /** Constituents of an index as Moomoo classifies them ("sp500", "ndx", "russell3000"); throws without Moomoo or when it has no such list */
  async getUniverse(name: string): Promise<{ symbols: string[]; plate: string }> {
    return this.apiGet('universe', { name }, 30000);
  }

  /** Gap / movers scan over the built-in list plus `extra` symbols (your watchlist) */
  async getScan(extra: string[]): Promise<{ rows: ScanRow[]; universe: number; source: DataSource }> {
    return this.apiGet('scan', { symbols: extra.join(',') }, 25000);
  }

  private optionQuotesSupported = true;

  /** Live marks for held contracts ("SYMBOL|YYYY-MM-DD|strike|call"). Empty when the feed has no option quotes. */
  async getOptionQuotes(contracts: string[]): Promise<{ key: string; mark: number; bid: number; ask: number; last: number; iv?: number }[]> {
    if (!this.optionQuotesSupported || !contracts.length) return [];
    try {
      const data = await this.apiGet<{ quotes: { key: string; mark: number; bid: number; ask: number; last: number; iv?: number }[] }>(
        'optionquotes',
        { contracts: contracts.join(',') },
        8000
      );
      return data.quotes ?? [];
    } catch (error) {
      // servers without an option quote feed (e.g. the deployed site) answer "Unknown endpoint": stop asking
      if (error instanceof Error && /Unknown endpoint/i.test(error.message)) this.optionQuotesSupported = false;
      return [];
    }
  }

  // Get available expiration dates for options
  async getOptionExpirations(symbol: string, moomooOnly = false): Promise<string[]> {
    const data = await this.apiGet<{ expirations: string[] }>('options/expirations', {
      symbol: this.normalizeSymbol(symbol),
      ...(moomooOnly ? { source: 'moomoo' } : {}),
    }, 45000, true);
    return data.expirations ?? [];
  }

  // Subscribe to real-time price updates (polling-based for free API)
  subscribeToPrice(
    symbol: string,
    callback: (price: number) => void,
    includePrePost: boolean = false,
    // reports the feed going down (after 3 failures in a row) and coming back
    onStatus?: (ok: boolean, message?: string) => void
  ): () => void {
    let isActive = true;
    let inFlight = false;
    let failures = 0;
    // when the local server streams Moomoo's pushes, prices arrive as they happen and polling only steps in as a backup
    let lastPushAt = 0;

    const pollPrice = async () => {
      if (!isActive || inFlight || Date.now() - lastPushAt < 5000) {
        return;
      }
      inFlight = true;
      try {
        const price = await this.getCurrentPrice(symbol, includePrePost);
        failures = 0;
        if (isActive) onStatus?.(true);
        if (isActive && price > 0) {
          callback(price);
        }
      } catch (error) {
        // Keep the last real price on screen; just retry on the next tick
        console.warn(`Live price fetch failed for ${symbol}`, error);
        failures += 1;
        if (isActive && failures >= 3) onStatus?.(false, error instanceof Error ? error.message : String(error));
      } finally {
        inFlight = false;
      }
    };

    void pollPrice();
    const intervalId = setInterval(() => {
      void pollPrice();
    }, RealMarketDataService.PRICE_POLL_INTERVAL_MS);

    const stream = this.openStream({ symbol: this.normalizeSymbol(symbol), prepost: String(includePrePost) }, (event, data) => {
      if (!isActive || event !== 'quote') return;
      const price = (data as { price?: number }).price;
      if (typeof price === 'number' && price > 0) {
        lastPushAt = Date.now();
        this.priceCache.set(symbol, price);
        onStatus?.(true);
        callback(price);
      }
    });

    return () => {
      isActive = false;
      clearInterval(intervalId);
      stream();
    };
  }

  /**
   * Live updates from the local server (Server-Sent Events). Only a local app with Moomoo offers this: anywhere else the
   * request fails and the connection is closed, so the caller just keeps polling. Returns the function that closes it.
   */
  openStream(params: Record<string, string>, onEvent: (event: string, data: unknown) => void): () => void {
    if (typeof EventSource === 'undefined') return () => undefined;
    let es: EventSource | null = null;
    try {
      const { url, token } = apiTarget('stream');
      es = new EventSource(`${url}?${new URLSearchParams(token ? { ...params, token } : params).toString()}`);
    } catch {
      return () => undefined;
    }
    const handle = (event: string) => (m: MessageEvent) => {
      try {
        const data = JSON.parse(m.data);
        onEvent(event, data);
        // the server could not stream: stop reconnecting and let polling carry on
        if (event === 'problem') es?.close();
      } catch {
        /* ignore a malformed message */
      }
    };
    for (const ev of ['ready', 'quote', 'contract', 'problem']) es.addEventListener(ev, handle(ev));
    return () => {
      es?.close();
      es = null;
    };
  }
}
