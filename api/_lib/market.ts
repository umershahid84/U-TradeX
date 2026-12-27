// Market data handlers shared by the Vercel serverless functions (api/*.ts) and the
// Vite dev server (see vite.config.ts). Backed by yahoo-finance2, which performs the
// cookie/crumb handshake Yahoo requires and works server-side without CORS limits.
import YahooFinanceModule from 'yahoo-finance2';
import { SCAN_UNIVERSE } from './universe';

const YahooFinance: any = (YahooFinanceModule as any).default ?? YahooFinanceModule;
const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

export interface ApiResult {
  status: number;
  body: unknown;
  cacheSeconds?: number;
}

type Query = Record<string, string | undefined>;

const DAY = 24 * 60 * 60 * 1000;

// Yahoo only serves intraday history for a limited window
const INTRADAY_MAX_DAYS: Record<string, number> = {
  '1m': 7,
  '2m': 59,
  '5m': 59,
  '15m': 59,
  '30m': 59,
  '90m': 59,
  '60m': 729,
  '1h': 729,
};

const RANGE_DAYS: Record<string, number> = {
  '1d': 5, // look back far enough to find the last session on weekends/holidays
  '5d': 8,
  '1mo': 31,
  '3mo': 92,
  '6mo': 183,
  '1y': 366,
  '2y': 731,
  '5y': 1827,
  '10y': 3653,
};

const nyDate = (ms: number) =>
  new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

const fail = (status: number, message: string): ApiResult => ({ status, body: { error: message } });

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function chart(q: Query): Promise<ApiResult> {
  const symbol = q.symbol?.trim();
  if (!symbol) return fail(400, 'symbol is required');
  const interval = q.interval || '5m';
  const range = q.range || '1d';
  const prepost = q.prepost === 'true';

  const now = Date.now();
  let period1: number;
  if (range === 'ytd') period1 = Date.UTC(new Date().getUTCFullYear(), 0, 1);
  else if (range === 'max') period1 = 0;
  else period1 = now - (RANGE_DAYS[range] ?? 5) * DAY;

  const maxDays = INTRADAY_MAX_DAYS[interval];
  if (maxDays) period1 = Math.max(period1, now - maxDays * DAY);

  let result: any;
  try {
    result = await yf.chart(symbol, {
      period1: new Date(period1),
      interval,
      includePrePost: prepost,
    });
  } catch (e) {
    return fail(502, `Yahoo request failed for ${symbol}: ${errMessage(e)}`);
  }

  let bars: { time: number; open: number; high: number; low: number; close: number; volume: number }[] = [];
  let lastTime = 0;
  for (const b of result?.quotes ?? []) {
    if (b.open == null || b.high == null || b.low == null || b.close == null) continue;
    const time = new Date(b.date).getTime();
    if (time <= lastTime) continue;
    lastTime = time;
    bars.push({ time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 });
  }

  // Trim the look-back window down to what was asked for
  if (bars.length && (range === '1d' || range === '5d')) {
    const days = [...new Set(bars.map((b) => nyDate(b.time)))];
    const keep = new Set(days.slice(-(range === '1d' ? 1 : 5)));
    bars = bars.filter((b) => keep.has(nyDate(b.time)));
  }

  if (!bars.length) return fail(404, `No data returned for ${symbol}`);
  return { status: 200, body: { symbol, bars }, cacheSeconds: 1 };
}

async function quote(q: Query): Promise<ApiResult> {
  const symbol = q.symbol?.trim();
  if (!symbol) return fail(400, 'symbol is required');
  const prepost = q.prepost === 'true';

  let r: any;
  try {
    r = await yf.quote(symbol);
  } catch (e) {
    return fail(502, `Yahoo request failed for ${symbol}: ${errMessage(e)}`);
  }

  // regularMarketPrice only reflects the regular session. With extended hours on, use whichever of the
  // regular / pre-market / after-hours prices was traded most recently (Yahoo reports the 8 pm to 4 am gap
  // as "PREPRE", where the latest price is still the evening's after-hours one).
  const ms = (v: unknown) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : 0) || 0;
  let price = r?.regularMarketPrice;
  if (prepost) {
    let latest = ms(r?.regularMarketTime);
    if (r?.preMarketPrice && ms(r?.preMarketTime) > latest) {
      price = r.preMarketPrice;
      latest = ms(r.preMarketTime);
    }
    if (r?.postMarketPrice && ms(r?.postMarketTime) > latest) price = r.postMarketPrice;
  }
  if (!price || price <= 0) return fail(404, `No live price for ${symbol}`);

  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    status: 200,
    body: {
      symbol,
      name: r.shortName ?? r.longName ?? undefined,
      price,
      marketState: r.marketState,
      timestamp: Date.now(),
      regularPrice: n(r.regularMarketPrice),
      regularChange: n(r.regularMarketChange),
      regularChangePercent: n(r.regularMarketChangePercent),
      previousClose: n(r.regularMarketPreviousClose),
      bid: n(r.bid),
      ask: n(r.ask),
      preMarketPrice: n(r.preMarketPrice),
      preMarketChange: n(r.preMarketChange),
      preMarketChangePercent: n(r.preMarketChangePercent),
      postMarketPrice: n(r.postMarketPrice),
      postMarketChange: n(r.postMarketChange),
      postMarketChangePercent: n(r.postMarketChangePercent),
    },
    cacheSeconds: 1,
  };
}

// Several quotes in one request, for the watchlist. Unknown symbols are listed in `missing`.
async function quotes(q: Query): Promise<ApiResult> {
  const symbols = [...new Set((q.symbols ?? '').split(',').map((x) => x.trim()).filter(Boolean))].slice(0, 40);
  if (!symbols.length) return fail(400, 'symbols is required');

  let list: any[];
  try {
    list = (await yf.quote(symbols, {}, { validateResult: false })) as any[];
  } catch (e) {
    return fail(502, `Yahoo request failed: ${errMessage(e)}`);
  }

  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const bySymbol = new Map<string, any>((list ?? []).map((r) => [String(r.symbol).toUpperCase(), r]));
  const out: any[] = [];
  const missing: string[] = [];
  for (const symbol of symbols) {
    const r = bySymbol.get(symbol.toUpperCase());
    if (!r || n(r.regularMarketPrice) === null) {
      missing.push(symbol);
      continue;
    }
    out.push({
      symbol,
      name: r.shortName ?? r.longName ?? '',
      price: r.regularMarketPrice,
      change: n(r.regularMarketChange),
      changePercent: n(r.regularMarketChangePercent),
      marketState: r.marketState,
      preMarketPrice: n(r.preMarketPrice),
      preMarketChangePercent: n(r.preMarketChangePercent),
      postMarketPrice: n(r.postMarketPrice),
      postMarketChangePercent: n(r.postMarketChangePercent),
    });
  }
  return { status: 200, body: { quotes: out, missing }, cacheSeconds: 2 };
}

async function optionExpirations(q: Query): Promise<ApiResult> {
  const symbol = q.symbol?.trim();
  if (!symbol) return fail(400, 'symbol is required');
  try {
    const r: any = await yf.options(symbol);
    const expirations = (r?.expirationDates ?? []).map((d: Date) => new Date(d).toISOString().split('T')[0]);
    return { status: 200, body: { expirations }, cacheSeconds: 60 };
  } catch (e) {
    return fail(502, `Yahoo request failed for ${symbol}: ${errMessage(e)}`);
  }
}

const contract = (c: any) => ({
  strike: c.strike ?? 0,
  lastPrice: c.lastPrice ?? 0,
  bid: c.bid ?? 0,
  ask: c.ask ?? 0,
  volume: c.volume ?? 0,
  openInterest: c.openInterest ?? 0,
  impliedVolatility: c.impliedVolatility ?? 0,
  inTheMoney: !!c.inTheMoney,
});

async function options(q: Query): Promise<ApiResult> {
  const symbol = q.symbol?.trim();
  if (!symbol) return fail(400, 'symbol is required');
  try {
    const r: any = await yf.options(symbol, q.date ? { date: new Date(q.date) } : {});
    const chains = (r?.options ?? []).map((o: any) => ({
      expirationDate: new Date(o.expirationDate).toISOString().split('T')[0],
      calls: (o.calls ?? []).map(contract),
      puts: (o.puts ?? []).map(contract),
    }));
    return { status: 200, body: { chains }, cacheSeconds: 10 };
  } catch (e) {
    return fail(502, `Yahoo request failed for ${symbol}: ${errMessage(e)}`);
  }
}

// ---- Market-wide Fear & Greed ----
export interface FearGreedComponent { name: string; score: number; rating: string }
export interface MarketFearGreed {
  score: number;
  rating: string;
  previousClose: number | null;
  previousWeek: number | null;
  previousMonth: number | null;
  previousYear: number | null;
  updated: string;
  source: 'cnn' | 'estimate';
  components: FearGreedComponent[];
}

const fgRating = (score: number) =>
  score < 25 ? 'extreme fear' : score < 45 ? 'fear' : score < 55 ? 'neutral' : score < 75 ? 'greed' : 'extreme greed';

const CNN_COMPONENTS: Record<string, string> = {
  market_momentum_sp500: 'Market momentum',
  stock_price_strength: 'Stock price strength',
  stock_price_breadth: 'Stock price breadth',
  put_call_options: 'Put/call options',
  market_volatility_vix: 'Volatility (VIX)',
  junk_bond_demand: 'Junk bond demand',
  safe_haven_demand: 'Safe haven demand',
};

// CNN's index, which is the one people mean by "Fear & Greed". It is an unofficial endpoint, so
// it can be blocked or change; the caller falls back to an estimate.
async function fetchCnnFearGreed(): Promise<MarketFearGreed> {
  const res = await fetch('https://production.dataviz.cnn.io/index/fearandgreed/graphdata', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      Referer: 'https://www.cnn.com/',
      Origin: 'https://www.cnn.com',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`CNN returned ${res.status}`);
  const d: any = await res.json();
  const fg = d?.fear_and_greed;
  if (!fg || typeof fg.score !== 'number') throw new Error('Unexpected CNN response');
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return {
    score: fg.score,
    rating: String(fg.rating ?? fgRating(fg.score)).toLowerCase(),
    previousClose: num(fg.previous_close),
    previousWeek: num(fg.previous_1_week),
    previousMonth: num(fg.previous_1_month),
    previousYear: num(fg.previous_1_year),
    updated: fg.timestamp,
    source: 'cnn',
    components: Object.entries(CNN_COMPONENTS)
      .filter(([k]) => typeof d[k]?.score === 'number')
      .map(([k, name]) => ({ name, score: d[k].score, rating: String(d[k].rating ?? fgRating(d[k].score)).toLowerCase() })),
  };
}

// Rough stand-in built from Yahoo data when CNN is unreachable. Same idea as CNN's index
// (volatility, momentum, safe haven and junk bond demand) but fewer inputs, so it will not match.
async function estimateFearGreed(): Promise<MarketFearGreed> {
  const daily = async (symbol: string): Promise<number[]> => {
    const r: any = await yf.chart(symbol, { period1: new Date(Date.now() - 400 * DAY), interval: '1d' });
    return (r?.quotes ?? []).map((q: any) => q.close).filter((c: unknown) => typeof c === 'number');
  };
  const [vix, spx, spy, tlt, hyg, ief] = await Promise.all(
    ['^VIX', '^GSPC', 'SPY', 'TLT', 'HYG', 'IEF'].map(daily)
  );
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const clamp = (x: number) => Math.max(-1, Math.min(1, x));
  const ret = (a: number[], n: number) => a[a.length - 1] / a[a.length - 1 - n] - 1;
  const at = (x: number) => Math.round((50 + clamp(x) * 50) * 10) / 10;

  const parts: FearGreedComponent[] = [
    { name: 'Volatility (VIX)', score: at(-((vix[vix.length - 1] - mean(vix.slice(-50))) / mean(vix.slice(-50))) / 0.4) },
    { name: 'Market momentum', score: at((spx[spx.length - 1] / mean(spx.slice(-125)) - 1) / 0.1) },
    { name: 'Safe haven demand', score: at((ret(spy, 20) - ret(tlt, 20)) / 0.08) },
    { name: 'Junk bond demand', score: at((ret(hyg, 20) - ret(ief, 20)) / 0.04) },
  ].map((p) => ({ ...p, rating: fgRating(p.score) }));

  const score = Math.round(mean(parts.map((p) => p.score)) * 10) / 10;
  return {
    score,
    rating: fgRating(score),
    previousClose: null,
    previousWeek: null,
    previousMonth: null,
    previousYear: null,
    updated: new Date().toISOString(),
    source: 'estimate',
    components: parts,
  };
}

async function feargreed(): Promise<ApiResult> {
  try {
    return { status: 200, body: await fetchCnnFearGreed(), cacheSeconds: 120 };
  } catch (cnnError) {
    try {
      return { status: 200, body: await estimateFearGreed(), cacheSeconds: 120 };
    } catch (e) {
      return fail(502, `Fear & Greed unavailable (${errMessage(cnnError)}; ${errMessage(e)})`);
    }
  }
}

// ---- Gap / movers scanner (Yahoo version; delayed). The local Moomoo feed replaces it with live snapshots. ----
export interface ScanRow {
  symbol: string;
  name: string;
  /** Latest price, including pre-market, after-hours and overnight trades where the feed has them */
  price: number;
  prevClose: number | null;
  /** Gap: the open vs the previous close in the regular session, otherwise the extended-hours move vs the last regular close */
  gapPct: number | null;
  /** Regular-session change vs the previous close */
  dayPct: number | null;
  /** Volume vs normal for this time of day (null when the feed does not say) */
  volumeRatio: number | null;
  volume: number | null;
  session: string;
  source: 'yahoo' | 'moomoo';
}

async function scan(q: Query): Promise<ApiResult> {
  const extra = (q.symbols ?? '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
  const symbols = [...new Set([...SCAN_UNIVERSE, ...extra])];
  const batches: string[][] = [];
  for (let i = 0; i < symbols.length; i += 80) batches.push(symbols.slice(i, i + 80));

  const results = await Promise.all(
    batches.map((b) => yf.quote(b, {}, { validateResult: false }).catch(() => [] as any[]))
  );
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const ms = (v: unknown) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : 0);
  const rows: ScanRow[] = [];
  for (const r of results.flat() as any[]) {
    const regular = n(r.regularMarketPrice);
    if (!regular || regular <= 0) continue;
    let price = regular;
    let latest = ms(r.regularMarketTime);
    let ext = false;
    if (n(r.preMarketPrice) && ms(r.preMarketTime) > latest) { price = r.preMarketPrice; latest = ms(r.preMarketTime); ext = true; }
    if (n(r.postMarketPrice) && ms(r.postMarketTime) > latest) { price = r.postMarketPrice; ext = true; }
    const open = n(r.regularMarketOpen);
    const prev = n(r.regularMarketPreviousClose);
    const live = r.marketState === 'REGULAR';
    const gapPct = live
      ? (open && prev ? (open / prev - 1) * 100 : null)
      : ext ? (price / regular - 1) * 100 : null;
    const avgVol = n(r.averageDailyVolume3Month) ?? n(r.averageDailyVolume10Day);
    const vol = n(r.regularMarketVolume);
    rows.push({
      symbol: String(r.symbol),
      name: r.shortName ?? r.longName ?? '',
      price,
      prevClose: prev,
      gapPct,
      dayPct: n(r.regularMarketChangePercent),
      volumeRatio: live && avgVol && vol ? vol / avgVol : null,
      volume: vol,
      session: String(r.marketState ?? ''),
      source: 'yahoo',
    });
  }
  if (!rows.length) return fail(502, 'Yahoo returned no quotes for the scan');
  return { status: 200, body: { rows, universe: symbols.length, source: 'yahoo' }, cacheSeconds: 10 };
}

const routes: Record<string, (q: Query) => Promise<ApiResult>> = {
  scan,
  feargreed,
  quotes,
  chart,
  quote,
  options,
  'options/expirations': optionExpirations,
};

export async function route(path: string, query: Query): Promise<ApiResult> {
  // a view that asked for Moomoo data only (source=moomoo) never gets Yahoo: this router is the Yahoo side
  if (query.source === 'moomoo' && ['options', 'options/expirations', 'chart', 'quote', 'quotes'].includes(path.replace(/^\/+|\/+$/g, ''))) {
    return fail(503, 'Moomoo is not connected here: this view uses Moomoo data only (start the app on the computer that runs OpenD, with MOOMOO_ENABLED=true)');
  }
  const handler = routes[path.replace(/^\/+|\/+$/g, '')];
  if (!handler) return fail(404, `Unknown endpoint: ${path}`);
  return handler(query);
}
