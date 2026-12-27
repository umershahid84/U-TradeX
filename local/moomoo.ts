// Local-only live market data from your own Moomoo account, through the OpenD gateway on this computer.
//
// READ-ONLY BY DESIGN: this code never builds a trade request, and the connection refuses to send anything
// except the quote commands in transport.ts (ALLOWED_CMDS), so even a bug cannot place an order. Orders in
// this app are paper orders; nothing here can touch real money.
//
// Used only by the Vite dev server (vite.config.ts). It is not part of the Vercel build.
import { sessionAt, Session } from '../src/utils/marketSessions';
import type { ApiResult, ScanRow } from '../api/_lib/market';
import { SCAN_UNIVERSE } from '../api/_lib/universe';
import { QuoteTransport, TcpTransport, WsTransport, errText, ALLOWED_CMDS, PUSH } from './transport';

export { ALLOWED_CMDS };

export interface MoomooConfig {
  host: string;
  port: number;
  /** 'tcp' = OpenD's API port (11111 by default); 'ws' = its WebSocket port (33333 by default) */
  protocol?: 'tcp' | 'ws';
  /** The WebSocket key set in OpenD (ws only) */
  key?: string;
  ssl?: boolean;
  /** Never fall back to Yahoo for quotes: show an error instead of delayed prices */
  only?: boolean;
}

const US_MARKET = 11; // Qot_Common.QotMarket_US_Security
const SUB_BASIC = 1; // Qot_Common.SubType_Basic
const SUB_ORDERBOOK = 2; // Qot_Common.SubType_OrderBook
const MAX_SUBSCRIPTIONS = 60;
// the Air Gap scanner may hold this many candle subscriptions at once; the rest of its symbols use Yahoo
const SCAN_SLOTS = 25;
// OpenD only lets a subscription be cancelled a minute after it was made
const MIN_SUB_AGE_MS = 65_000;
// a subscription not asked about for this long may be cancelled to make room
const STALE_SUB_MS = 3 * 60_000;
const RETRY_AFTER_FAILURE_MS = 15000;

type Query = Record<string, string | undefined>;

// Yahoo-style index symbols the app uses -> Moomoo US index codes
const INDEX_CODES: Record<string, string> = {
  '^GSPC': '.SPX', '^SPX': '.SPX', SPX: '.SPX', '^DJI': '.DJI', '^IXIC': '.IXIC', '^VIX': '.VIX', '^NDX': '.NDX', NDX: '.NDX', '^XSP': '.XSP', XSP: '.XSP',
};
// the index codes OpenD accepts are not documented for every index: when the first one gets no price the next is tried
const INDEX_ALIASES: Record<string, string[]> = { '.SPX': ['.SPX', '.INX', 'SPX'], '.NDX': ['.NDX', 'NDX'], '.XSP': ['.XSP', 'XSP'], '.DJI': ['.DJI'], '.IXIC': ['.IXIC'], '.VIX': ['.VIX'] };

/** App symbols the US feed can serve: plain tickers (BRK-B becomes BRK.B) and the main indices. Futures use Yahoo. */
export const toMoomooCode = (symbol: string): string | null => {
  const s = symbol.trim().toUpperCase();
  if (INDEX_CODES[s]) return INDEX_CODES[s];
  // an index typed the way Moomoo writes it (.SPX, .NDX, .DJI, .IXIC, .VIX)
  if (/^\.[A-Z]{2,5}$/.test(s)) return s;
  return /^[A-Z]{1,5}(?:[.-][A-Z])?$/.test(s) ? s.replace('-', '.') : null;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null);

interface Ext {
  price?: number | null;
  changeVal?: number | null;
  changeRate?: number | null;
}

// session order across a trading day; to find "the latest price" walk backwards from the current session
const CYCLE: Session[] = ['overnight', 'pre', 'regular', 'post'];

/** The most recent price: the current session's own price if there is one, otherwise the previous session's */
export const pickPrice = (
  b: { curPrice?: number | null; preMarket?: Ext | null; afterMarket?: Ext | null; overnight?: Ext | null },
  session: Session
): number | null => {
  const byName: Record<string, number | null> = {
    overnight: num(b.overnight?.price),
    pre: num(b.preMarket?.price),
    regular: num(b.curPrice),
    post: num(b.afterMarket?.price),
  };
  let i = CYCLE.indexOf(session === 'closed' ? 'post' : session);
  for (let n = 0; n < CYCLE.length; n++, i = (i + CYCLE.length - 1) % CYCLE.length) {
    const p = byName[CYCLE[i]];
    if (p !== null) return p;
  }
  return null;
};

/** One BasicQot from OpenD, shaped like the /api/quote response */
export const toQuoteBody = (symbol: string, b: any, prepost: boolean, now = Date.now()) => {
  const session = sessionAt(now);
  const regular = num(b.curPrice);
  const prev = num(b.lastClosePrice);
  const pre = b.preMarket as Ext | undefined;
  const post = b.afterMarket as Ext | undefined;
  const night = b.overnight as Ext | undefined;
  const price = prepost ? pickPrice(b, session) : regular;
  const state: Record<Session, string> = { regular: 'REGULAR', pre: 'PRE', post: 'POST', overnight: 'OVERNIGHT', closed: 'CLOSED' };
  return {
    symbol,
    name: typeof b.name === 'string' ? b.name : undefined,
    price,
    marketState: state[session],
    timestamp: now,
    source: 'moomoo' as const,
    regularPrice: regular,
    regularChange: regular !== null && prev !== null ? regular - prev : null,
    regularChangePercent: regular !== null && prev ? ((regular - prev) / prev) * 100 : null,
    previousClose: prev,
    preMarketPrice: num(pre?.price),
    preMarketChange: num(pre?.price) !== null ? num(pre?.changeVal) ?? 0 : null,
    preMarketChangePercent: num(pre?.price) !== null ? num(pre?.changeRate) ?? 0 : null,
    postMarketPrice: num(post?.price),
    postMarketChange: num(post?.price) !== null ? num(post?.changeVal) ?? 0 : null,
    postMarketChangePercent: num(post?.price) !== null ? num(post?.changeRate) ?? 0 : null,
    overnightPrice: num(night?.price),
    overnightChange: num(night?.price) !== null ? num(night?.changeVal) ?? 0 : null,
    overnightChangePercent: num(night?.price) !== null ? num(night?.changeRate) ?? 0 : null,
  };
};

// ---- candles ----
// API interval -> OpenD candle type (Qot_Common.KLType) and subscription type (SubType)
const KL: Record<string, { klType: number; subType: number; ms: number }> = {
  '1m': { klType: 1, subType: 11, ms: 60_000 },
  '5m': { klType: 6, subType: 7, ms: 300_000 },
  '15m': { klType: 7, subType: 8, ms: 900_000 },
  '30m': { klType: 8, subType: 9, ms: 1_800_000 },
  '60m': { klType: 9, subType: 10, ms: 3_600_000 },
  '1h': { klType: 9, subType: 10, ms: 3_600_000 },
  // daily and longer candles (Moomoo: KLType Day/Week/Month/Quarter, SubType KL_Day/Week/Month/Quarter)
  '1d': { klType: 2, subType: 6, ms: 86_400_000 },
  '1wk': { klType: 3, subType: 12, ms: 7 * 86_400_000 },
  '1mo': { klType: 4, subType: 13, ms: 30 * 86_400_000 },
  '3mo': { klType: 11, subType: 15, ms: 91 * 86_400_000 },
};

const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const nyParts = (ms: number) => {
  const p: Record<string, number> = {};
  nyFmt.formatToParts(new Date(ms)).forEach((x) => x.type !== 'literal' && (p[x.type] = +x.value));
  return p;
};
const nyDate = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** "2026-11-11 09:35:00" (New York time) -> epoch ms */
export const etToMs = (s: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const offset = (t: number) => {
    const p = nyParts(t);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
  };
  return guess - offset(guess - offset(guess));
};

interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }

export const klToBars = (list: any[]): Bar[] =>
  (list ?? [])
    .filter((k) => !k.isBlank && k.openPrice != null && k.closePrice != null && k.highPrice != null && k.lowPrice != null)
    .map((k) => ({
      time: typeof k.timestamp === 'number' && k.timestamp > 0 ? Math.round(k.timestamp * 1000) : etToMs(String(k.time)),
      open: k.openPrice,
      high: k.highPrice,
      low: k.lowPrice,
      close: k.closePrice,
      volume: Number(String(k.volume ?? 0)),
    }))
    .filter((b) => Number.isFinite(b.time))
    .sort((a, b) => a.time - b.time);

/**
 * Lay Moomoo's recent candles over the history from Yahoo (which lags by about 15 minutes). Moomoo may label a
 * candle by its end rather than its start, so line the two feeds up by checking which alignment matches
 * the prices both of them have.
 */
export const mergeBars = (yahoo: Bar[], mm: Bar[], ivMs: number): Bar[] => {
  if (!mm.length) return yahoo;
  const yBy = new Map(yahoo.map((b) => [b.time, b]));
  const score = (shift: number) => {
    let sum = 0, n = 0;
    for (const b of mm.slice(0, -2)) {
      const y = yBy.get(b.time + shift);
      if (y) {
        sum += Math.abs(y.close - b.close) / (y.close || 1);
        n++;
      }
    }
    return { avg: n ? sum / n : Infinity, n };
  };
  const end = score(-ivMs), start = score(0);
  // no overlap to compare: assume candles are labelled by their end time
  const shift = start.n >= 3 && start.avg < end.avg ? 0 : -ivMs;
  const first = yahoo.length ? yahoo[0].time : -Infinity;
  const out = new Map(yBy);
  for (const b of mm) {
    const t = b.time + shift;
    if (t >= first) out.set(t, { ...b, time: t });
  }
  return [...out.values()].sort((a, b) => a.time - b.time);
};

/** Same trimming the main API does for 1d / 5d ranges: keep only the last N New York trading days */
const trimDays = (bars: Bar[], range: string): Bar[] => {
  if (!bars.length || (range !== '1d' && range !== '5d')) return bars;
  const days = [...new Set(bars.map((b) => nyDate(b.time)))];
  const keep = new Set(days.slice(-(range === '1d' ? 1 : 5)));
  return bars.filter((b) => keep.has(nyDate(b.time)));
};

/**
 * Moomoo may label an intraday candle by its start or its end. Without Yahoo to compare against, read it from the data:
 * the first candle of a day starts at 4:00 (extended hours) or 9:30 ET, so it is labelled 4:00 / 9:30 plus one candle if the
 * labels are end times. Returns the shift (ms) that makes the labels candle starts.
 */
export const labelShift = (bars: Bar[], ivMs: number): number => {
  if (ivMs >= 86_400_000 || !bars.length) return 0;
  const firstOfDay = new Map<string, number>();
  for (const b of bars) if (!firstOfDay.has(nyDate(b.time))) firstOfDay.set(nyDate(b.time), b.time);
  const iv = ivMs / 60_000;
  let start = 0, end = 0;
  for (const t of firstOfDay.values()) {
    const p = nyParts(t);
    const m = (p.hour ?? 0) * 60 + (p.minute ?? 0);
    if (m === 240 || m === 570) start++;
    else if (m === 240 + iv || m === 570 + iv) end++;
  }
  return end > start ? -ivMs : 0;
};

/** Where a chart range begins (ms), or 0 for all history */
export const rangeStartMs = (range: string, now = Date.now()): number => {
  const day = 86_400_000;
  const days: Record<string, number> = { '1d': 4, '5d': 9, '1mo': 31, '3mo': 93, '6mo': 184, '1y': 367, '2y': 732, '5y': 1828, '10y': 3654 };
  if (range === 'ytd') return Date.UTC(new Date(now).getUTCFullYear(), 0, 1);
  return days[range] ? now - days[range] * day : 0;
};

const aggregateMs = (bars: Bar[], ms: number): Bar[] => {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = Math.floor(b.time / ms) * ms;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    } else out.push({ ...b, time: t });
  }
  return out;
};

/** Connection to OpenD that can only ask for market data */
export class MoomooQuoteClient {
  private t: QuoteTransport | null = null;
  private starting: Promise<void> | null = null;
  private subscribed = new Set<string>();
  private subscribedOn: QuoteTransport | null = null;
  /** Which extended-hours variant of a candle subscription OpenD accepted for GetKL (by sub type) */
  private klExtended = new Map<number, boolean>();
  private subMeta = new Map<string, { code: string; subType: number; extended: boolean; madeAt: number; usedAt: number }>();
  private markSubscribed(key: string, code: string, subType: number, extended: boolean) {
    this.subscribed.add(key);
    this.subMeta.set(key, { code, subType, extended, madeAt: Date.now(), usedAt: Date.now() });
  }
  private downUntil = 0;
  /** Why the connection failed (cleared on success) */
  lastError = '';
  /** Last symbol OpenD would not serve (bad code, or no quote rights) */
  note = '';

  constructor(private cfg: MoomooConfig, private makeTransport?: (cfg: MoomooConfig) => QuoteTransport) {}

  get connected(): boolean {
    return !!this.t?.connected;
  }
  get subscriptionCount(): number {
    return this.subscribed.size;
  }

  private create(): QuoteTransport {
    const t = this.makeTransport ? this.makeTransport(this.cfg) : this.cfg.protocol === 'ws' ? new WsTransport(this.cfg) : new TcpTransport(this.cfg);
    t.onPush = (cmd, msg) => this.handlePush(cmd, msg);
    return t;
  }

  // ---- live pushes: OpenD sends a quote / order book whenever it changes, after we subscribe ----
  private quoteListeners = new Set<(code: string, qot: any) => void>();
  private bookListeners = new Set<(code: string, book: { bid: number; ask: number }) => void>();

  /** Called for every pushed basic quote (code, BasicQot). Returns the function that stops listening. */
  onQuote(cb: (code: string, qot: any) => void): () => void {
    this.quoteListeners.add(cb);
    return () => this.quoteListeners.delete(cb);
  }
  /** Called for every pushed order book with its best bid and ask */
  onBook(cb: (code: string, book: { bid: number; ask: number }) => void): () => void {
    this.bookListeners.add(cb);
    return () => this.bookListeners.delete(cb);
  }

  private handlePush(cmd: number, msg: any) {
    if (cmd === PUSH.BASIC_QOT) {
      for (const b of msg?.s2c?.basicQotList ?? []) {
        const code = String(b.security?.code ?? '').toUpperCase();
        if (code) this.quoteListeners.forEach((cb) => cb(code, b));
      }
    } else if (cmd === PUSH.ORDER_BOOK) {
      const s2c = msg?.s2c;
      const code = String(s2c?.security?.code ?? '').toUpperCase();
      if (!code) return;
      const best = (list: any[]) => Number(list?.[0]?.price ?? 0) || 0;
      const book = { bid: best(s2c.orderBookBidList), ask: best(s2c.orderBookAskList) };
      this.bookListeners.forEach((cb) => cb(code, book));
    }
  }

  /** Start receiving pushes for codes (quotes, and the order book for option contracts); returns the codes now live */
  async watch(codes: string[], orderBook = false): Promise<string[]> {
    const t = await this.ensure();
    const live = await this.subscribe(t, codes, SUB_BASIC);
    if (orderBook && live.length) await this.subscribe(t, live, SUB_ORDERBOOK);
    return live;
  }

  private async ensure(): Promise<QuoteTransport> {
    if (this.t?.connected) return this.t;
    if (Date.now() < this.downUntil) throw new Error(this.lastError || 'OpenD unavailable');
    this.starting ??= (async () => {
      const t = this.create();
      try {
        await t.start();
        this.t = t;
        this.lastError = '';
      } catch (e) {
        this.lastError = errText(e);
        this.downUntil = Date.now() + RETRY_AFTER_FAILURE_MS;
        t.close();
        this.t = null;
        throw e;
      }
    })().finally(() => {
      this.starting = null;
    });
    await this.starting;
    return this.t!;
  }

  /** The market OpenD reports for an index it listed (the US stocks' market unless it says otherwise) */
  private codeMarket = new Map<string, number>();
  private securities(codes: string[]) {
    return codes.map((code) => ({ market: this.codeMarket.get(code) ?? US_MARKET, code }));
  }

  /** What each way of pricing one code answers, with the exact reason when it fails (for the probe) */
  async diagnoseQuote(code: string): Promise<Record<string, unknown>> {
    const t = await this.ensure();
    const out: Record<string, unknown> = {};
    const sec = this.securities([code]);
    try {
      await t.Sub({ c2s: { securityList: sec, subTypeList: [SUB_BASIC], isSubOrUnSub: true, isRegOrUnRegPush: false } });
      out.subscribe = 'ok';
    } catch (e) {
      out.subscribe = `error: ${errText(e)}`;
    }
    try {
      const r = await t.GetBasicQot({ c2s: { securityList: sec } });
      const b = r?.s2c?.basicQotList?.[0];
      out.basicQot = b ? { curPrice: b.curPrice ?? null, lastClose: b.lastClosePrice ?? null, updateTime: b.updateTime ?? null, secStatus: b.secStatus ?? null } : 'empty list';
    } catch (e) {
      out.basicQot = `error: ${errText(e)}`;
    }
    try {
      const r = await this.snapshotCall(t, [code]);
      const sn = r?.s2c?.snapshotList?.[0];
      out.snapshot = sn ? { curPrice: sn.basic?.curPrice ?? null, lastClose: sn.basic?.lastClosePrice ?? null, name: sn.basic?.name ?? null } : 'empty list';
    } catch (e) {
      out.snapshot = `error: ${errText(e)}`;
    }
    try {
      const r = await t.GetStaticInfo({ c2s: { securityList: sec } });
      const x = r?.s2c?.staticInfoList?.[0];
      out.staticInfo = x ? { code: x.basic?.security?.code, market: x.basic?.security?.market, name: x.basic?.name, secType: x.basic?.secType } : 'not found';
    } catch (e) {
      out.staticInfo = `error: ${errText(e)}`;
    }
    return out;
  }

  /** The US indices OpenD knows (code, market, name), asked once per connection */
  private indexCache: { code: string; market: number; name: string }[] | null = null;
  async usIndices(): Promise<{ code: string; market: number; name: string }[]> {
    if (this.indexCache) return this.indexCache;
    const t = await this.ensure();
    const res = await this.limited('static', 8, () => t.GetStaticInfo({ c2s: { market: US_MARKET, secType: 6 } }));
    const list = (res?.s2c?.staticInfoList ?? []).map((x: any) => ({
      code: String(x?.basic?.security?.code ?? ''),
      market: Number(x?.basic?.security?.market ?? US_MARKET),
      name: String(x?.basic?.name ?? ''),
    })).filter((x: { code: string }) => x.code);
    this.indexCache = list;
    return list;
  }
  /** Look an index up by symbol or name among the codes OpenD lists; remembers the market it reports */
  async findIndex(want: string): Promise<{ code: string; market: number; name: string } | null> {
    const list = await this.usIndices();
    const w = want.replace(/^\.|^\^/, '').toUpperCase();
    const byName: Record<string, RegExp> = { SPX: /s&p\s*500|标普\s*500/i, NDX: /nasdaq[\s-]*100|纳斯达克\s*100|纳指\s*100/i, XSP: /mini.*s&p|xsp/i, DJI: /dow\s*jones|道琼斯/i, IXIC: /nasdaq\s*comp|纳斯达克综合/i, VIX: /vix|volatility/i };
    const aliasCodes: Record<string, string[]> = { SPX: ['SPX', 'INX', 'SP500'], NDX: ['NDX'], XSP: ['XSP'], DJI: ['DJI'], IXIC: ['IXIC'], VIX: ['VIX'] };
    const norm = (c: string) => c.replace(/^\./, '').toUpperCase();
    const hit =
      list.find((x) => norm(x.code) === w) ??
      list.find((x) => (aliasCodes[w] ?? []).includes(norm(x.code))) ??
      (byName[w] ? list.find((x) => byName[w].test(x.name)) : undefined) ??
      null;
    if (hit) this.codeMarket.set(hit.code, hit.market);
    return hit;
  }

  /** Subscribe to `subType` for the codes; returns the codes that are now subscribed */
  private async subscribe(t: QuoteTransport, codes: string[], subType: number, extended = false): Promise<string[]> {
    if (this.subscribedOn !== t) {
      this.subscribed.clear(); // subscriptions belong to a connection
      this.subMeta.clear();
      this.subscribedOn = t;
    }
    const key = (c: string) => `${c}|${subType}|${extended ? 1 : 0}`;
    const now = Date.now();
    // what is in use stays fresh; a subscription nobody has asked about for a while is the first to go when the slots run out
    codes.forEach((c) => { const m = this.subMeta.get(key(c)); if (m) m.usedAt = now; });
    const need = codes.filter((c) => !this.subscribed.has(key(c)));
    let free = MAX_SUBSCRIPTIONS - this.subscribed.size;
    if (need.length > free) {
      // OpenD only frees a slot a minute after it was taken, and a live stream must not lose its feed: only unused ones go
      const mine = new Set(codes.map(key));
      const stale = [...this.subMeta.entries()]
        .filter(([k, m]) => !mine.has(k) && now - m.madeAt > MIN_SUB_AGE_MS && now - m.usedAt > STALE_SUB_MS)
        .sort((x, y) => x[1].usedAt - y[1].usedAt);
      for (const [, m] of stale) {
        if (free >= need.length) break;
        try {
          await this.unsubscribe(t, m.code, m.subType, m.extended);
          free++;
        } catch {
          /* it stays; the next call tries again */
        }
      }
    }
    const take = need.slice(0, Math.max(0, free));
    const sub = (list: string[]) =>
      t.Sub({
        c2s: { securityList: this.securities(list), subTypeList: [subType], isSubOrUnSub: true, isRegOrUnRegPush: subType === SUB_BASIC || subType === SUB_ORDERBOOK, ...(extended ? { extendedTime: true } : {}) },
      });
    if (take.length) {
      try {
        await sub(take);
        take.forEach((c) => this.markSubscribed(key(c), c, subType, extended));
      } catch {
        // one bad code fails the batch: find the good ones
        for (const c of take) {
          try {
            await sub([c]);
            this.markSubscribed(key(c), c, subType, extended);
          } catch (single) {
            this.note = `${c}: ${errText(single)}`;
          }
        }
      }
    }
    return codes.filter((c) => this.subscribed.has(key(c)));
  }

  /** Basic quotes by moomoo code; codes OpenD can't serve are left out */
  async quotes(codes: string[]): Promise<Map<string, any>> {
    const t = await this.ensure();
    const live = await this.subscribe(t, codes, SUB_BASIC);
    const out = new Map<string, any>();
    if (live.length) {
      const res = await t.GetBasicQot({ c2s: { securityList: this.securities(live) } });
      for (const b of res?.s2c?.basicQotList ?? []) out.set(String(b.security?.code).toUpperCase(), b);
    }
    // an index (or anything the live subscription refuses) can still be priced from a snapshot, which needs no subscription
    const missing = codes.filter((c) => !out.has(c.toUpperCase()) && c.startsWith('.'));
    if (missing.length) {
      try {
        const snaps = await this.snapshots(t, missing);
        for (const [c, sn] of snaps) if (sn?.basic) out.set(String(c).toUpperCase(), sn.basic);
      } catch {
        /* the caller reports that no price came back */
      }
    }
    return out;
  }

  /** The most recent candles for a code at an API interval ('5m', '1h', ...); null if that interval is not offered */
  private scanSubs: { code: string; subType: number; extended: boolean; at: number }[] = [];

  /** Cancel a subscription (read-only housekeeping: it frees one of the account's quote slots) */
  private async unsubscribe(t: QuoteTransport, code: string, subType: number, extended: boolean) {
    try {
      await t.Sub({ c2s: { securityList: this.securities([code]), subTypeList: [subType], isSubOrUnSub: false, isRegOrUnRegPush: false, ...(extended ? { extendedTime: true } : {}) } });
    } finally {
      this.subscribed.delete(`${code}|${subType}|${extended ? 1 : 0}`);
      this.subMeta.delete(`${code}|${subType}|${extended ? 1 : 0}`);
      this.scanSubs = this.scanSubs.filter((x) => !(x.code === code && x.subType === subType && x.extended === extended));
    }
  }

  /**
   * The most recent candles. With `scan` the request comes from the Air Gap scanner, which may only hold SCAN_SLOTS
   * subscriptions: when they are all taken the oldest is cancelled for the new symbol, and if none is old enough yet the
   * answer is null (the caller uses Yahoo for that symbol).
   */
  async candles(code: string, interval: string, extended: boolean, opts: { scan?: boolean } = {}): Promise<{ bars: Bar[]; ms: number } | null> {
    const spec = KL[interval];
    if (!spec) return null;
    const t = await this.ensure();
    if (opts.scan) {
      const known = this.scanSubs.find((s) => s.code === code && s.subType === spec.subType && s.extended === extended);
      if (!known) {
        if (this.scanSubs.length >= SCAN_SLOTS) {
          const oldest = this.scanSubs[0];
          if (Date.now() - oldest.at < MIN_SUB_AGE_MS) return null;
          this.scanSubs.shift();
          try {
            await this.unsubscribe(t, oldest.code, oldest.subType, oldest.extended);
          } catch {
            /* the slot is reused anyway */
          }
        }
      }
    }
    // OpenD sometimes answers "subscribe to KL_xMin first" although the subscription went through (seen with extended hours on):
    // wait a moment and ask again, then try the other extended-hours variant of the subscription, and remember what worked
    const variants = [this.klExtended.get(spec.subType) ?? extended, !(this.klExtended.get(spec.subType) ?? extended)];
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ext = attempt < 2 ? variants[0] : variants[1];
      const ok = await this.subscribe(t, [code], spec.subType, ext);
      if (!ok.length) return null;
      if (opts.scan && !this.scanSubs.some((s) => s.code === code && s.subType === spec.subType && s.extended === ext)) {
        this.scanSubs.push({ code, subType: spec.subType, extended: ext, at: Date.now() });
      }
      if (attempt > 0) await new Promise((r) => setTimeout(r, 300));
      try {
        const res = await t.GetKL({ c2s: { rehabType: 1, klType: spec.klType, security: this.securities([code])[0], reqNum: 1000 } });
        if (ext !== extended) this.klExtended.set(spec.subType, ext);
        return { bars: klToBars(res?.s2c?.klList), ms: spec.ms };
      } catch (e) {
        lastErr = e;
        if (!/subscri/i.test(errText(e))) throw e;
      }
    }
    throw lastErr;
  }

  /** Older candles by date ("YYYY-MM-DD"), a page at a time (uses the account's history-candle quota) */
  async history(code: string, interval: string, from: string, to: string, extended: boolean): Promise<Bar[]> {
    const spec = KL[interval];
    if (!spec) return [];
    const t = await this.ensure();
    const out: Bar[] = [];
    let key: unknown = null;
    for (let page = 0; page < 12; page++) {
      const res = await this.limited('history', 20, () => t.RequestHistoryKL({
        c2s: {
          rehabType: 1, klType: spec.klType, security: this.securities([code])[0], beginTime: from, endTime: to, maxAckKLNum: 1000,
          ...(extended && spec.ms < 86_400_000 ? { extendedTime: true } : {}),
          ...(key ? { nextReqKey: key } : {}),
        },
      }));
      out.push(...klToBars(res?.s2c?.klList));
      key = res?.s2c?.nextKLKey;
      if (!key || !(key as { length?: number }).length) break;
    }
    return out;
  }

  // ---- options ----
  private chainStatic = new Map<string, { at: number; rows: OptionRow[] }>();
  private chainLive = new Map<string, { at: number; value: Promise<any> }>();

  // ---- index and sector lists ----
  private universeCache = new Map<string, { at: number; value: { symbols: string[]; plate: string } }>();

  /** The stocks of one plate or index by its code (e.g. ".SPX"), as plain tickers */
  private async plateTickers(t: QuoteTransport, code: string): Promise<string[]> {
    const res = await t.GetPlateSecurity({ c2s: { plate: { market: US_MARKET, code } } });
    const out: string[] = [];
    for (const it of res?.s2c?.staticInfoList ?? []) {
      const c = String(it?.basic?.security?.code ?? '').toUpperCase();
      // plain tickers only (no options, warrants or index codes); BRK.B becomes BRK-B like the rest of the app
      if (/^[A-Z]{1,5}(\.[A-Z])?$/.test(c)) out.push(c.replace('.', '-'));
    }
    return [...new Set(out)];
  }

  /**
   * Constituents of an index as Moomoo classifies it ("sp500", "ndx", "russell3000"): first by the index's own code, then by
   * looking for a plate with a matching name among the US plates. Cached for 12 hours.
   */
  async universe(name: string): Promise<{ symbols: string[]; plate: string }> {
    const hit = this.universeCache.get(name);
    if (hit && Date.now() - hit.at < 12 * 3600_000) return hit.value;
    const spec: Record<string, { codes: string[]; names: RegExp; min: number }> = {
      sp500: { codes: ['.SPX'], names: /s&p\s*500|sp\s*500|标普\s*500/i, min: 400 },
      ndx: { codes: ['.NDX'], names: /nasdaq[\s-]*100|纳斯达克\s*100|纳指\s*100/i, min: 80 },
      russell3000: { codes: ['.RUA'], names: /russell\s*3000|罗素\s*3000/i, min: 1500 },
    };
    const s = spec[name];
    if (!s) throw new Error(`Unknown list ${name}`);
    const t = await this.ensure();
    const tried: string[] = [];
    for (const code of s.codes) {
      try {
        const list = await this.plateTickers(t, code);
        tried.push(`${code}: ${list.length}`);
        if (list.length >= s.min) return this.remember(name, list, code);
      } catch (e) {
        tried.push(`${code}: ${errText(e)}`);
      }
    }
    // not an index OpenD serves directly: look for a plate by name
    const plates: { code: string; name: string }[] = [];
    for (const type of [4, 3, 0]) {
      try {
        const res = await t.GetPlateSet({ c2s: { market: US_MARKET, plateSetType: type } });
        for (const p of res?.s2c?.plateInfoList ?? []) if (!plates.some((x) => x.code === String(p.plate?.code))) plates.push({ code: String(p.plate?.code), name: String(p.name) });
      } catch (e) {
        tried.push(`plates(${type}): ${errText(e)}`);
      }
    }
    for (const p of plates.filter((x) => s.names.test(x.name))) {
      try {
        const list = await this.plateTickers(t, p.code);
        tried.push(`${p.name}: ${list.length}`);
        if (list.length >= s.min) return this.remember(name, list, `${p.name} (${p.code})`);
      } catch (e) {
        tried.push(`${p.name}: ${errText(e)}`);
      }
    }
    const near = plates.filter((x) => /index|constituent|500|100|russell|nasdaq|成分/i.test(x.name)).slice(0, 12).map((x) => x.name);
    throw new Error(`Moomoo has no list for ${name} (${tried.join('; ') || 'nothing found'})${near.length ? `. Similar plates: ${near.join(', ')}` : ''}`);
  }

  private remember(name: string, symbols: string[], plate: string) {
    const value = { symbols, plate };
    this.universeCache.set(name, { at: Date.now(), value });
    return value;
  }

  /** Expiry dates (YYYY-MM-DD) with listed options for an underlying */
  async optionExpirations(code: string): Promise<string[]> {
    const t = await this.ensure();
    const res = await this.limited('expirations', 8, () => t.GetOptionExpirationDate({ c2s: { owner: { market: US_MARKET, code } } }));
    return (res?.s2c?.dateList ?? [])
      .filter((d: any) => d.optionExpiryDateDistance == null || d.optionExpiryDateDistance >= 0)
      .map((d: any) => String(d.strikeTime))
      .sort();
  }

  /** Every strike of one expiry with its call and put contract codes (changes rarely, so cached for 10 minutes) */
  private async chainCodes(t: QuoteTransport, code: string, expiry: string): Promise<OptionRow[]> {
    const key = `${code}|${expiry}`;
    const hit = this.chainStatic.get(key);
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.rows;
    const res = await this.limited('chain', 8, () => t.GetOptionChain({ c2s: { owner: { market: US_MARKET, code }, beginTime: expiry, endTime: expiry } }));
    const rows: OptionRow[] = [];
    for (const chain of res?.s2c?.optionChain ?? []) {
      for (const it of chain.option ?? []) {
        const strike = it.call?.optionExData?.strikePrice ?? it.put?.optionExData?.strikePrice;
        if (typeof strike === 'number') rows.push({ strike, call: it.call?.basic?.security?.code, put: it.put?.basic?.security?.code });
      }
    }
    this.chainStatic.set(key, { at: Date.now(), rows });
    return rows;
  }

  /** Snapshots (last, bid, ask, volume, open interest, IV) for option contract codes, in batches */
  // OpenD limits how often some requests may be made (snapshots 60 per 30 s, option chains and expirations 10 per 30 s, history 30):
  // stay under each limit by waiting for a free slot (never failing the caller) and wait out a refusal
  private stamps = new Map<string, number[]>();
  private async limited<T>(name: string, limit: number, fn: () => Promise<T>): Promise<T> {
    const WINDOW = 30_000;
    for (let attempt = 0; ; attempt++) {
      for (;;) {
        const now = Date.now();
        const list = (this.stamps.get(name) ?? []).filter((x) => now - x < WINDOW);
        this.stamps.set(name, list);
        if (list.length < limit) break;
        await new Promise((r) => setTimeout(r, list[0] + WINDOW - now + 50));
      }
      this.stamps.get(name)!.push(Date.now());
      try {
        return await fn();
      } catch (e) {
        if (/high frequency|too frequent|frequency/i.test(errText(e)) && attempt < 3) {
          // the window is full on OpenD's side: treat it as full on ours for a while
          this.stamps.set(name, Array.from({ length: limit }, () => Date.now()));
          continue;
        }
        throw e;
      }
    }
  }
  private snapshotCall(t: QuoteTransport, codes: string[]): Promise<any> {
    return this.limited('snapshot', 50, () => t.GetSecuritySnapshot({ c2s: { securityList: this.securities(codes) } }));
  }

  private async snapshots(t: QuoteTransport, codes: string[]): Promise<Map<string, any>> {
    const out = new Map<string, any>();
    for (let i = 0; i < codes.length; i += 200) {
      const res = await this.snapshotCall(t, codes.slice(i, i + 200));
      for (const sn of res?.s2c?.snapshotList ?? []) out.set(String(sn.basic?.security?.code), sn);
    }
    return out;
  }

  private badCodes = new Set<string>();
  private scanCache: { at: number; key: string; rows: Map<string, any> } | null = null;

  /**
   * Snapshots for many stock codes. A code OpenD does not know fails the whole batch, so a failing batch is split
   * in halves until the bad code is found; bad codes are remembered and skipped next time. Capped per scan (40 requests) so a
   * list full of dead tickers cannot exhaust OpenD's request limit.
   */
  async stockSnapshots(codes: string[]): Promise<Map<string, any>> {
    const key = codes.join(',');
    if (this.scanCache && this.scanCache.key === key && Date.now() - this.scanCache.at < 10_000) return this.scanCache.rows;
    const t = await this.ensure();
    const out = new Map<string, any>();
    let calls = 0;
    const run = async (chunk: string[]): Promise<void> => {
      if (!chunk.length || calls >= 40) return;
      calls++;
      try {
        const res = await this.snapshotCall(t, chunk);
        for (const sn of res?.s2c?.snapshotList ?? []) out.set(String(sn.basic?.security?.code), sn);
      } catch (e) {
        if (chunk.length === 1) {
          this.badCodes.add(chunk[0]);
          this.note = `${chunk[0]}: ${errText(e)}`;
          return;
        }
        // if the error names the offending code, drop just that one; otherwise split the batch in half
        const named = chunk.find((c) => new RegExp(`(^|[^A-Z0-9.])${c.replace('.', '\\.')}([^A-Z0-9.]|$)`).test(errText(e)));
        if (named) {
          this.badCodes.add(named);
          this.note = `${named}: ${errText(e)}`;
          await run(chunk.filter((c) => c !== named));
          return;
        }
        const mid = Math.ceil(chunk.length / 2);
        await run(chunk.slice(0, mid));
        await run(chunk.slice(mid));
      }
    };
    const todo = codes.filter((c) => !this.badCodes.has(c));
    for (let i = 0; i < todo.length; i += 50) await run(todo.slice(i, i + 50));
    this.scanCache = { at: Date.now(), key, rows: out };
    return out;
  }

  /** One expiry's chain with live prices; strikes further than 40% from spot are left out */
  /** `window`: how far from the price (as a fraction) to read strikes; the whole chain of an index is thousands of contracts */
  optionChain(code: string, expiry: string, window = 0.4): Promise<{ calls: any[]; puts: any[]; spot: number }> {
    const key = `${code}|${expiry}|${window}`;
    const hit = this.chainLive.get(key);
    if (hit && Date.now() - hit.at < 4000) return hit.value; // protect OpenD's request limits
    const value = (async () => {
      const t = await this.ensure();
      const [rows, spotQuote] = await Promise.all([this.chainCodes(t, code, expiry), this.quotes([code])]);
      let spot = num(spotQuote.get(code)?.curPrice) ?? 0;
      // no index price from OpenD: centre the strikes on the ETF that tracks it (SPX is about 10x SPY, XSP about SPY), then take the exact level from put-call parity below
      let centre = spot;
      if (!spot && (code === '.SPX' || code === '.XSP')) {
        const etf = num((await this.quotes(['SPY'])).get('SPY')?.curPrice);
        if (etf) centre = etf * (code === '.SPX' ? 10 : 1);
      }
      const near = rows.filter((r) => !centre || (r.strike >= centre * (1 - window) && r.strike <= centre * (1 + window)));
      const codes = near.flatMap((r) => [r.call, r.put]).filter((c): c is string => !!c);
      const snaps = await this.snapshots(t, codes);
      // the index level implied by the options (strike + call - put at the strike where they cost the same), when OpenD gave no price
      if (!spot) {
        let best: { k: number; gap: number; level: number } | null = null;
        for (const r of near) {
          const cs = r.call ? snaps.get(r.call)?.basic : undefined, ps = r.put ? snaps.get(r.put)?.basic : undefined;
          if (!cs || !ps || !(cs.bidPrice > 0 && cs.askPrice > 0 && ps.bidPrice > 0 && ps.askPrice > 0)) continue;
          const c = (cs.bidPrice + cs.askPrice) / 2, p = (ps.bidPrice + ps.askPrice) / 2;
          if (!best || Math.abs(c - p) < best.gap) best = { k: r.strike, gap: Math.abs(c - p), level: r.strike + c - p };
        }
        if (best) spot = best.level;
      }
      const make = (c: string | undefined, strike: number, call: boolean) => {
        const sn = c ? snaps.get(c) : undefined;
        if (!sn) return null;
        const b = sn.basic, x = sn.optionExData;
        return {
          strike,
          lastPrice: b.curPrice ?? 0,
          bid: b.bidPrice ?? 0,
          ask: b.askPrice ?? 0,
          volume: Number(String(b.volume ?? 0)),
          openInterest: x?.openInterest ?? 0,
          impliedVolatility: (x?.impliedVolatility ?? 0) / 100, // Moomoo reports percent
          // Moomoo's own Greeks for the contract: gamma exposure is built from these instead of being re-estimated
          delta: typeof x?.delta === 'number' ? x.delta : undefined,
          gamma: typeof x?.gamma === 'number' ? x.gamma : undefined,
          vega: typeof x?.vega === 'number' ? x.vega : undefined,
          inTheMoney: spot ? (call ? spot > strike : spot < strike) : false,
        };
      };
      return {
        calls: near.map((r) => make(r.call, r.strike, true)).filter(Boolean) as any[],
        puts: near.map((r) => make(r.put, r.strike, false)).filter(Boolean) as any[],
        spot,
      };
    })();
    this.chainLive.set(key, { at: Date.now(), value });
    value.catch(() => this.chainLive.delete(key));
    return value;
  }

  /** Best bid and ask of a stock, from a snapshot (null when OpenD gives none, e.g. overnight) */
  async bidAsk(code: string): Promise<{ bid: number; ask: number } | null> {
    const b = (await this.snapshots(await this.ensure(), [code])).get(code)?.basic;
    return b && b.bidPrice > 0 && b.askPrice > 0 ? { bid: b.bidPrice, ask: b.askPrice } : null;
  }

  /** Moomoo contract codes for keys like "SPY|2026-11-27|760|call" */
  async resolveContracts(contracts: string[]): Promise<{ key: string; contract: string }[]> {
    const t = await this.ensure();
    const want = contracts.map((c) => {
      const [symbol, expiry, strike, type] = c.split('|');
      return { key: c, code: toMoomooCode(symbol), expiry, strike: Number(strike), type: type === 'put' ? 'put' : 'call' };
    });
    const codes: { key: string; contract: string }[] = [];
    for (const w of want) {
      if (!w.code || !w.expiry || !Number.isFinite(w.strike)) continue;
      const row = (await this.chainCodes(t, w.code, w.expiry)).find((r) => Math.abs(r.strike - w.strike) < 0.0005);
      const contract = w.type === 'put' ? row?.put : row?.call;
      if (contract) codes.push({ key: w.key, contract });
    }
    return codes;
  }

  /** Live quotes for specific contracts: "SPY|2026-11-27|770|call" */
  async contractQuotes(contracts: string[]): Promise<any[]> {
    const t = await this.ensure();
    const codes = await this.resolveContracts(contracts);
    const snaps = await this.snapshots(t, codes.map((c) => c.contract));
    return codes.flatMap((c) => {
      const sn = snaps.get(c.contract);
      if (!sn) return [];
      const bid = sn.basic.bidPrice ?? 0, ask = sn.basic.askPrice ?? 0, last = sn.basic.curPrice ?? 0;
      return [{ key: c.key, bid, ask, last, mark: bid > 0 && ask > 0 ? (bid + ask) / 2 : last, iv: (sn.optionExData?.impliedVolatility ?? 0) / 100 }];
    });
  }

  close() {
    this.t?.close();
    this.t = null;
  }
}

interface OptionRow { strike: number; call?: string; put?: string }

type RouteFn = (path: string, query: Query) => Promise<ApiResult>;

/** Wraps the API router: quotes and the latest candles come from Moomoo; everything else is the original router */
export function withMoomoo(route: RouteFn, client: MoomooQuoteClient, cfg: MoomooConfig): RouteFn {
  const only = !!cfg.only;
  const tag = (body: any, source: string) => {
    if (body && typeof body === 'object') {
      if (Array.isArray(body.quotes)) body.quotes.forEach((q: any) => (q.source ??= source));
      else if (typeof body.price === 'number') body.source ??= source;
    }
    return body;
  };
  const unavailable = (why: string): ApiResult => ({ status: 503, body: { error: `Moomoo: ${why || 'no data'}` } });

  // index codes: the first alias that returns a price is remembered for the session
  const resolved = new Map<string, string>();
  const indexNoPrice = new Map<string, number>();
  const triedWhy = new Map<string, string>();
  const resolveCode = async (code: string): Promise<string> => {
    const aliases = INDEX_ALIASES[code];
    if (!aliases) return code;
    const known = resolved.get(code);
    if (known) return known;
    // an index OpenD would not price a moment ago is not asked about again for five minutes (every attempt costs several requests)
    const failedAt = indexNoPrice.get(code);
    if (failedAt && Date.now() - failedAt < 5 * 60_000) return code;
    const why: string[] = [];
    // first ask OpenD which index codes it has and use the one it lists
    try {
      const hit = await client.findIndex(code);
      if (hit) {
        const b = (await client.quotes([hit.code])).get(hit.code.toUpperCase());
        if (num(b?.curPrice)) {
          resolved.set(code, hit.code);
          return hit.code;
        }
        why.push(`${hit.code} (${hit.name}) is listed but returned no price`);
      } else {
        why.push('not in OpenD\'s list of US indices');
      }
    } catch (e) {
      why.push(`index list: ${errText(e)}`);
    }
    for (const alias of aliases) {
      try {
        const b = (await client.quotes([alias])).get(alias);
        if (num(b?.curPrice)) {
          resolved.set(code, alias);
          return alias;
        }
        why.push(`${alias}: no price`);
      } catch (e) {
        why.push(`${alias}: ${errText(e)}`);
      }
    }
    // OpenD did not price this index under any code we know: say exactly that (not an unrelated earlier error)
    indexNoPrice.set(code, Date.now());
    triedWhy.set(code, `OpenD returned no price for ${code} (${why.join('; ')}${client.note ? `; OpenD said: ${client.note}` : ''}). Open /api/moomoo-probe?symbol=${code.replace('.', '')} to see what it answers`);
    return code;
  };
  // OpenD answers ".SPX: US stock indices are not supported" for the index price, but it does serve the index's options: the level
  // is taken from the nearest expiry's put-call parity (strike + call - put where they cost the same), cached for 20 seconds
  const impliedCache = new Map<string, { at: number; level: number }>();
  const impliedRunning = new Map<string, Promise<number | null>>();
  const impliedLevel = (code: string): Promise<number | null> => {
    const hit = impliedCache.get(code);
    if (hit && Date.now() - hit.at < 20_000) return Promise.resolve(hit.level);
    const running = impliedRunning.get(code);
    if (running) return running;
    const job = computeImplied(code).finally(() => impliedRunning.delete(code));
    impliedRunning.set(code, job);
    return job;
  };
  const computeImplied = async (code: string): Promise<number | null> => {
    try {
      const dates = await client.optionExpirations(code);
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const expiry = dates.find((d) => d >= today) ?? dates[0];
      if (!expiry) return null;
      // only the strikes around the price are needed to find where call and put cost the same
      const chain = await client.optionChain(code, expiry, 0.02);
      if (chain.spot > 0) {
        impliedCache.set(code, { at: Date.now(), level: chain.spot });
        return chain.spot;
      }
    } catch {
      /* no level available */
    }
    return null;
  };
  const codeOf = async (symbol: string): Promise<string | null> => {
    const c = toMoomooCode(symbol);
    return c && c.startsWith('.') ? resolveCode(c) : c;
  };

  const handle: RouteFn = async (path, query) => {
    const p = path.replace(/^\/+|\/+$/g, '');
    if (p === 'moomoo-status') {
      return {
        status: 200,
        body: { enabled: true, protocol: cfg.protocol ?? 'tcp', host: cfg.host, port: cfg.port, moomooOnly: only, connected: client.connected, subscriptions: client.subscriptionCount, lastError: client.lastError || null, note: client.note || null, readOnly: true },
      };
    }

    // what OpenD answers for an index (default SPX): open http://localhost:3000/api/moomoo-probe?symbol=SPX to see it
    if (p === 'moomoo-probe') {
      const sym = (query.symbol || 'SPX').toUpperCase();
      const base = toMoomooCode(sym);
      const candidates = [...new Set([...(base && INDEX_ALIASES[base] ? INDEX_ALIASES[base] : base ? [base] : []), sym, `.${sym}`])];
      const report: any[] = [];
      for (const c of candidates) {
        const row: any = { code: c };
        try {
          const b = (await client.quotes([c])).get(c);
          row.quote = b ? { price: num(b.curPrice), name: b.name ?? null } : 'no quote returned';
        } catch (e) {
          row.quote = `error: ${errText(e)}`;
        }
        try {
          row.diagnosis = await client.diagnoseQuote(c);
        } catch (e) {
          row.diagnosis = `error: ${errText(e)}`;
        }
        try {
          const d = await client.optionExpirations(c);
          row.expirations = { count: d.length, first: d.slice(0, 5) };
        } catch (e) {
          row.expirations = `error: ${errText(e)}`;
        }
        report.push(row);
      }
      let indices: any = null;
      try {
        const all = await client.usIndices();
        indices = { count: all.length, hasSPX: all.some((x: any) => x.code === '.SPX'), asked: all.filter((x: any) => ['.SPX', '.SPXW', '.XSP', '.NDX', '.RUT', '.DJI', '.IXIC', '.VIX', '.INX', '.SPXPM'].includes(x.code) || /^S&P 500( Index)?$/i.test(x.name)) };
      } catch (e) {
        indices = `error: ${errText(e)}`;
      }
      return { status: 200, body: { symbol: sym, resolved: base ? resolved.get(base) ?? null : null, openDNote: client.note || null, usIndices: indices, candidates: report, note: 'read-only check: the US indices OpenD lists, then quote and option expirations per code' } };
    }

    if (p === 'universe') {
      try {
        const u = await client.universe(String(query.name ?? ''));
        return { status: 200, body: { name: query.name, symbols: u.symbols, plate: u.plate, source: 'moomoo' }, cacheSeconds: 600 };
      } catch (e) {
        return { status: 404, body: { error: errText(e) } };
      }
    }

    if (p === 'quote') {
      let quoteWhy = '';
      const code = await codeOf(query.symbol ?? '');
      if (code) {
        const skip = code.startsWith('.') && Date.now() - (indexNoPrice.get(code) ?? 0) < 5 * 60_000;
        if (!skip) {
          try {
            const b = (await client.quotes([code])).get(code);
            const body = b && toQuoteBody(query.symbol!.trim(), b, query.prepost === 'true');
            if (body && body.price !== null && body.price > 0) {
              // the header asks for the bid and ask too (every 10 seconds): they come from a snapshot, and are left out if it fails
              const ba = query.book === '1' && !code.startsWith('.') ? await client.bidAsk(code).catch(() => null) : null;
              return { status: 200, body: ba ? { ...body, ...ba } : body, cacheSeconds: 1 };
            }
          } catch (e) {
            client.lastError = errText(e);
            quoteWhy = errText(e);
          }
          if (code.startsWith('.')) indexNoPrice.set(code, Date.now());
        }
        // an index OpenD will not price: use the level its options imply (labelled as such)
        if (code.startsWith('.')) {
          const level = await impliedLevel(code);
          if (level) {
            const empty = { regularChange: null, regularChangePercent: null, previousClose: null, preMarketPrice: null, preMarketChange: null, preMarketChangePercent: null, postMarketPrice: null, postMarketChange: null, postMarketChangePercent: null };
            return { status: 200, body: { symbol: query.symbol, price: level, marketState: sessionAt(Date.now()) === 'regular' ? 'REGULAR' : 'CLOSED', timestamp: Date.now(), source: 'moomoo-implied', regularPrice: level, ...empty }, cacheSeconds: 5 };
          }
        }
        if (only) return unavailable(quoteWhy || triedWhy.get(toMoomooCode(query.symbol ?? '') ?? '') || client.note || `Moomoo returned no quote for ${query.symbol}`);
      } else if (only) {
        return unavailable(`${query.symbol} is not available from Moomoo here`);
      }
    }

    if (p === 'quotes') {
      const symbols = [...new Set((query.symbols ?? '').split(',').map((x) => x.trim()).filter(Boolean))];
      const eligible = symbols.filter((s) => toMoomooCode(s));
      const codeFor = new Map<string, string>();
      for (const s of eligible) codeFor.set(s, (await codeOf(s)) ?? toMoomooCode(s)!);
      const fromMoomoo = new Map<string, any>();
      let failure = '';
      if (eligible.length) {
        try {
          const got = await client.quotes(eligible.map((s) => codeFor.get(s)!));
          for (const s of eligible) {
            const b = got.get(codeFor.get(s)!);
            const regular = num(b?.curPrice);
            if (!b || regular === null) continue;
            const body = toQuoteBody(s, b, false);
            fromMoomoo.set(s, {
              symbol: s,
              name: b.name ?? '',
              price: regular,
              change: body.regularChange,
              changePercent: body.regularChangePercent,
              marketState: body.marketState,
              preMarketPrice: body.preMarketPrice,
              preMarketChangePercent: body.preMarketChangePercent,
              postMarketPrice: body.postMarketPrice,
              postMarketChangePercent: body.postMarketChangePercent,
              overnightPrice: body.overnightPrice,
              overnightChangePercent: body.overnightChangePercent,
              source: 'moomoo',
            });
          }
        } catch (e) {
          failure = errText(e);
          client.lastError = failure;
        }
      }
      if (only) {
        if (failure && !fromMoomoo.size) return unavailable(failure);
        const left = symbols.filter((s) => !fromMoomoo.has(s));
        return { status: 200, body: { quotes: symbols.map((s) => fromMoomoo.get(s)).filter(Boolean), missing: left }, cacheSeconds: 2 };
      }
      if (eligible.length) {
        const rest = symbols.filter((s) => !fromMoomoo.has(s));
        let yahoo: any = { quotes: [], missing: [] };
        if (rest.length) {
          const r = await route('quotes', { ...query, symbols: rest.join(',') });
          if (r.status !== 200 && !fromMoomoo.size) return r;
          if (r.status === 200) yahoo = tag(r.body, 'yahoo');
        }
        const byName = new Map<string, any>([...fromMoomoo, ...(yahoo.quotes ?? []).map((q: any): [string, any] => [q.symbol, q])]);
        return { status: 200, body: { quotes: symbols.map((s) => byName.get(s)).filter(Boolean), missing: yahoo.missing ?? [] }, cacheSeconds: 2 };
      }
    }

    if (p === 'options/expirations' || p === 'options') {
      let optionsWhy = '';
      const code = await codeOf(query.symbol ?? '');
      // index options (SPX, NDX) are tried too: OpenD answers, or says why it cannot
      if (code) {
        try {
          const dates = await client.optionExpirations(code);
          if (p === 'options/expirations') return { status: 200, body: { expirations: dates, source: 'moomoo' }, cacheSeconds: 60 };
          const expiry = query.date && dates.includes(query.date.slice(0, 10)) ? query.date.slice(0, 10) : dates[0];
          if (expiry) {
            // an index chain is thousands of contracts: read the strikes within 15% of the price only
            const chain = await client.optionChain(code, expiry, code.startsWith('.') ? 0.15 : 0.4);
            return { status: 200, body: { chains: [{ expirationDate: expiry, calls: chain.calls, puts: chain.puts, spot: chain.spot || undefined }], source: 'moomoo' }, cacheSeconds: 4 };
          }
        } catch (e) {
          client.lastError = errText(e);
          optionsWhy = errText(e);
        }
        if (only || query.source === 'moomoo') return unavailable(optionsWhy || triedWhy.get(toMoomooCode(query.symbol ?? '') ?? '') || client.note || `no options for ${query.symbol}`);
      } else if (only || query.source === 'moomoo') {
        return unavailable(`options for ${query.symbol} are not available from Moomoo here`);
      }
    }

    if (p === 'scan') {
      const extra = (query.symbols ?? '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
      const symbols = [...new Set([...SCAN_UNIVERSE, ...extra])];
      const byCode = new Map<string, string>();
      for (const sym of symbols) {
        const c = toMoomooCode(sym);
        if (c && !c.startsWith('.')) byCode.set(c, sym);
      }
      try {
        const snaps = await client.stockSnapshots([...byCode.keys()]);
        const session = sessionAt(Date.now());
        const rows: ScanRow[] = [];
        for (const [code, sn] of snaps) {
          const b = sn.basic;
          const regular = num(b.curPrice);
          if (!regular) continue;
          const prev = num(b.lastClosePrice);
          const open = num(b.openPrice);
          const price = pickPrice({ curPrice: regular, preMarket: b.preMarket, afterMarket: b.afterMarket, overnight: b.overnight }, session) ?? regular;
          const gapPct = session === 'regular' ? (open && prev ? (open / prev - 1) * 100 : null) : price !== regular ? (price / regular - 1) * 100 : null;
          rows.push({
            symbol: byCode.get(code) ?? code,
            name: b.name ?? '',
            price,
            prevClose: prev,
            gapPct,
            dayPct: prev ? (regular / prev - 1) * 100 : null,
            volumeRatio: num(b.volumeRatio),
            volume: b.volume != null ? Number(String(b.volume)) : null,
            session: session.toUpperCase(),
            source: 'moomoo',
          });
        }
        if (rows.length) return { status: 200, body: { rows, universe: byCode.size, source: 'moomoo' }, cacheSeconds: 10 };
      } catch (e) {
        client.lastError = errText(e);
      }
      if (only) return unavailable(client.lastError || client.note || 'no scan data');
    }

    if (p === 'optionquotes') {
      const contracts = (query.contracts ?? '').split(',').map((c) => c.trim()).filter(Boolean).slice(0, 40);
      if (!contracts.length) return { status: 200, body: { quotes: [] } };
      try {
        return { status: 200, body: { quotes: await client.contractQuotes(contracts), source: 'moomoo' }, cacheSeconds: 2 };
      } catch (e) {
        client.lastError = errText(e);
        return unavailable(client.lastError);
      }
    }

    if (p === 'chart') {
      const code = await codeOf(query.symbol ?? '');
      const interval = query.interval ?? '5m';
      const range = query.range ?? '1d';
      // source=moomoo: this request must be answered by Moomoo or fail, whatever MOOMOO_ONLY says
      if (only || query.source === 'moomoo') {
        // Moomoo-only: every candle comes from OpenD, nothing from Yahoo
        const base = interval === '2m' ? '1m' : interval;
        const spec = KL[base];
        if (!code) return unavailable(`${query.symbol} is not available from Moomoo here`);
        if (!spec) return unavailable(`${interval} candles are not available from Moomoo`);
        const extended = query.prepost === 'true' && spec.ms < 86_400_000;
        const scan = query.scan === '1' || query.yahoo === '1'; // the scanner's bulk requests use its own limited slots
        let live: { bars: Bar[]; ms: number } | null = null;
        try {
          live = await Promise.race([
            client.candles(code, base, extended, { scan }),
            new Promise<null>((_r, rej) => setTimeout(() => rej(new Error(`OpenD did not answer the ${base} candles for ${code} within 10 s`)), 10000)),
          ]);
        } catch (e) {
          client.lastError = errText(e);
          console.warn(`[moomoo] chart ${query.symbol} ${base}: ${client.lastError}`);
          return unavailable(client.lastError);
        }
        if ((!live || !live.bars.length) && code?.startsWith('.')) return unavailable(`OpenD gives no candles for the US index ${code}${client.note ? ` (${client.note})` : ''}: Moomoo's API does not provide US index prices or candles, only its options`);
        if (!live || !live.bars.length) return unavailable(`no ${base} candles for ${query.symbol} right now (OpenD's candle slots are busy or it has no data)`);
        const shift = labelShift(live.bars, spec.ms);
        let bars = live.bars.map((b) => ({ ...b, time: b.time + shift }));
        // OpenD's latest 1000 candles may not reach back far enough for the range: ask for the older part by date
        const start = rangeStartMs(range);
        let note = '';
        if (start && !scan && bars[0].time > start + spec.ms * 3) {
          try {
            const day = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
            const older = await Promise.race([
              client.history(code, base, day(start), day(bars[0].time), extended),
              new Promise<Bar[]>((_r, rej) => setTimeout(() => rej(new Error('history request timed out')), 12000)),
            ]);
            const seen = new Set(bars.map((b) => b.time));
            const sh = labelShift(older, spec.ms);
            bars = [...older.map((b) => ({ ...b, time: b.time + sh })).filter((b) => !seen.has(b.time) && b.time < bars[0].time), ...bars];
          } catch (e) {
            note = `older candles unavailable: ${errText(e)}`;
            console.warn(`[moomoo] history ${query.symbol} ${base}: ${errText(e)}`);
          }
        }
        if (start && range !== '1d' && range !== '5d') bars = bars.filter((b) => b.time >= start);
        bars = trimDays(bars, range);
        if (interval === '2m') bars = aggregateMs(bars, 120_000);
        if (!bars.length) return unavailable(`no ${interval} candles for ${query.symbol}`);
        return { status: 200, body: { symbol: query.symbol, bars, source: 'moomoo', ...(note ? { note } : {}) }, cacheSeconds: 1 };
      }
      // a full scan asks for Yahoo only: hundreds of symbols must not use up Moomoo's limited subscriptions
      if (query.yahoo === '1') return route(path, query);
      // intervals Moomoo's live candles do not cover are history: Yahoo, as before
      if (!code || !KL[interval]) return route(path, query);
      let live: { bars: Bar[]; ms: number } | null = null;
      try {
        // OpenD can stall (a full quote quota, a dropped connection): never keep the chart waiting for it
        live = await Promise.race([
          client.candles(code, interval, query.prepost === 'true', { scan: query.scan === '1' }),
          new Promise<null>((_r, rej) => setTimeout(() => rej(new Error(`OpenD did not answer the ${interval} candles for ${code} within 10 s`)), 10000)),
        ]);
      } catch (e) {
        client.lastError = errText(e);
        console.warn(`[moomoo] chart ${query.symbol} ${interval}: ${client.lastError} (showing Yahoo candles)`);
      }
      if (!live || !live.bars.length) return route(path, query);
      const base = await route(path, query);
      const yahooBars: Bar[] = base.status === 200 ? (base.body as any).bars : [];
      const merged = trimDays(mergeBars(yahooBars, live.bars, live.ms), range);
      return merged.length ? { status: 200, body: { symbol: query.symbol, bars: merged, source: 'moomoo+yahoo' }, cacheSeconds: 1 } : base;
    }

    if (only) return unavailable(`${p || 'this'} data is not offered by Moomoo here (Moomoo-only mode keeps Yahoo off)`);
    const result = await route(path, query);
    if (result.status === 200 && (p === 'quote' || p === 'quotes')) tag(result.body, 'yahoo');
    return result;
  };

  // The same chart asked for twice at once (re-renders, the chart and a script, a retry) shares one OpenD request: OpenD
  // answers one thing at a time, so duplicates only queue up behind each other and make everything time out.
  const chartInFlight = new Map<string, Promise<ApiResult>>();
  return (path, query) => {
    if (path.replace(/^\/+|\/+$/g, '') !== 'chart') return handle(path, query);
    const key = JSON.stringify([query.symbol, query.interval, query.range, query.prepost, query.scan, query.yahoo]);
    const running = chartInFlight.get(key);
    if (running) return running;
    const job = handle(path, query).finally(() => chartInFlight.delete(key));
    chartInFlight.set(key, job);
    return job;
  };
}
