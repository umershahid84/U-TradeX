// Charles Schwab market data (read-only) for the indices OpenD will not price (SPX, NDX, DJI, ...).
// Your app key, secret and login tokens stay in data/schwab.json on this computer (git-ignored) and are never sent to the browser.
// Schwab's login ("refresh token") lapses after a few days; the Schwab screen in the app shows the days left and reconnects in a minute.
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { sessionAt } from '../src/utils/marketSessions';
import { SCAN_UNIVERSE } from '../api/_lib/universe';

type Query = Record<string, string | undefined>;
interface ApiResult { status: number; body: unknown; cacheSeconds?: number }
type RouteFn = (path: string, query: Query) => Promise<ApiResult>;
interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }

/** Schwab's symbols for the indices the app knows under Yahoo-style names */
const SCHWAB_INDEX: Record<string, string> = {
  '^GSPC': '$SPX', '^SPX': '$SPX', SPX: '$SPX',
  '^NDX': '$NDX', NDX: '$NDX',
  '^DJI': '$DJI', DJI: '$DJI',
  '^IXIC': '$COMPX', IXIC: '$COMPX', COMPX: '$COMPX',
  '^RUT': '$RUT', RUT: '$RUT',
  '^VIX': '$VIX', VIX: '$VIX',
  '^XSP': '$XSP', XSP: '$XSP',
};
export const schwabSymbol = (s: string | undefined): string | null => SCHWAB_INDEX[(s ?? '').trim().toUpperCase()] ?? null;

/** Days Schwab keeps a login alive (the app shows the countdown; a rejected token also marks it expired) */
const REFRESH_DAYS = 7;
const API = 'https://api.schwabapi.com';
/** Register this callback URL in your Schwab app: the app listens on it (this computer only) and finishes the login by itself */
export const AUTO_CALLBACK_PORT = 8182;
export const AUTO_CALLBACK = `https://127.0.0.1:${AUTO_CALLBACK_PORT}/callback`;

interface Stored {
  appKey?: string;
  appSecret?: string;
  callback?: string;
  access?: string;
  accessExp?: number;
  refresh?: string;
  refreshIssued?: number;
  expired?: boolean;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Params = Record<string, string | number | boolean | undefined>;
const MAX_PER_MINUTE = 110;
const BULK_GAP_MS = 60_000 / 95;
// scans stop at this many requests in the last minute, so live prices always have room
const BULK_MAX = 90;
/** How long an answer is reused, by endpoint */
const TTL: Record<string, number> = { '/quotes': 1200, '/pricehistory': 8000, '/chains': 4000, '/expirationchain': 10 * 60_000 };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SchwabClient {
  private s: Stored = {};
  lastError = '';
  /** true while the local HTTPS callback listener is up */
  autoListening = false;
  constructor(private file = path.join(process.cwd(), 'data', 'schwab.json'), private fetcher: typeof fetch = fetch) {
    try {
      this.s = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.s = {};
    }
  }

  private persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.s, null, 2), { mode: 0o600 });
  }

  get configured() {
    return !!(this.s.appKey && this.s.appSecret);
  }
  get connected() {
    return this.configured && !!this.s.refresh && !this.s.expired && this.refreshLeftMs() > 0;
  }
  private refreshLeftMs() {
    return this.s.refreshIssued ? this.s.refreshIssued + REFRESH_DAYS * 86_400_000 - Date.now() : 0;
  }

  /** What the screen shows: never the secret or the tokens */
  status() {
    const left = this.refreshLeftMs();
    return {
      configured: this.configured,
      connected: this.connected,
      appKeyHint: this.s.appKey ? `${this.s.appKey.slice(0, 4)}…${this.s.appKey.slice(-3)}` : null,
      callback: this.s.callback ?? AUTO_CALLBACK,
      autoCallback: (this.s.callback ?? AUTO_CALLBACK) === AUTO_CALLBACK && this.autoListening,
      autoCallbackUrl: AUTO_CALLBACK,
      loginExpiresAt: this.s.refreshIssued ? this.s.refreshIssued + REFRESH_DAYS * 86_400_000 : null,
      daysLeft: this.s.refresh ? Math.max(0, Math.round((left / 86_400_000) * 10) / 10) : null,
      expired: !!this.s.refresh && (!!this.s.expired || left <= 0),
      lastError: this.lastError || null,
    };
  }

  save(appKey: string, appSecret: string, callback: string) {
    // an empty key or secret keeps the saved one (the screen never shows them back)
    const key = appKey.trim() || this.s.appKey || '', secret = appSecret.trim();
    if (!key) throw new Error('Enter the app key');
    if (!secret && !this.s.appSecret) throw new Error('Enter the app secret');
    const changed = key !== this.s.appKey || (secret && secret !== this.s.appSecret);
    this.s = { ...(changed ? {} : this.s), appKey: key, appSecret: secret || this.s.appSecret, callback: (callback.trim() || AUTO_CALLBACK).replace(/\/+$/, '') };
    this.lastError = '';
    this.persist();
  }

  disconnect() {
    const { appKey, appSecret, callback } = this.s;
    this.s = { appKey, appSecret, callback };
    this.persist();
  }

  authUrl(): string {
    if (!this.configured) throw new Error('Save the app key and secret first');
    return `${API}/v1/oauth/authorize?client_id=${encodeURIComponent(this.s.appKey!)}&redirect_uri=${encodeURIComponent(this.s.callback ?? AUTO_CALLBACK)}`;
  }

  private async tokenCall(form: Record<string, string>) {
    const basic = Buffer.from(`${this.s.appKey}:${this.s.appSecret}`).toString('base64');
    const r = await this.fetcher(`${API}/v1/oauth/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    const text = await r.text();
    let j: any = {};
    try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (!r.ok || !j.access_token) throw new Error(`Schwab login refused (${r.status}): ${j.error_description || j.error || text.slice(0, 160)}`);
    return j;
  }

  /** The page Schwab sends you to after you log in has `code=...` in its address: paste that address (or just the code) */
  async connect(pasted: string) {
    if (!this.configured) throw new Error('Save the app key and secret first');
    let code = pasted.trim();
    const m = /[?&]code=([^&\s]+)/.exec(code);
    if (m) code = m[1];
    code = decodeURIComponent(code);
    if (!code) throw new Error('Paste the address the browser ended on after you logged in to Schwab');
    try {
      const j = await this.tokenCall({ grant_type: 'authorization_code', code, redirect_uri: this.s.callback ?? AUTO_CALLBACK });
      this.s.access = j.access_token;
      this.s.accessExp = Date.now() + (Number(j.expires_in) || 1800) * 1000 - 60_000;
      this.s.refresh = j.refresh_token;
      this.s.refreshIssued = Date.now();
      this.s.expired = false;
      this.lastError = '';
      this.persist();
    } catch (e) {
      this.lastError = errText(e);
      throw e;
    }
  }

  private refreshing: Promise<string> | null = null;
  /** Requests that arrive together share one token renewal (Schwab may refuse the second of two) */
  private accessToken(): Promise<string> {
    return (this.refreshing ??= this.renewToken().finally(() => { this.refreshing = null; }));
  }

  private async renewToken(): Promise<string> {
    if (!this.connected) throw new Error(this.s.refresh ? 'Schwab login expired: reconnect it on the Schwab screen' : 'Schwab is not connected');
    if (this.s.access && (this.s.accessExp ?? 0) > Date.now()) return this.s.access;
    try {
      const j = await this.tokenCall({ grant_type: 'refresh_token', refresh_token: this.s.refresh! });
      this.s.access = j.access_token;
      this.s.accessExp = Date.now() + (Number(j.expires_in) || 1800) * 1000 - 60_000;
      if (j.refresh_token && j.refresh_token !== this.s.refresh) {
        this.s.refresh = j.refresh_token;
        this.s.refreshIssued = Date.now();
      }
      this.persist();
      return this.s.access!;
    } catch (e) {
      // Schwab refused the stored login: it has lapsed
      if (/invalid_grant|unauthorized|refresh_token/i.test(errText(e))) {
        this.s.expired = true;
        this.persist();
      }
      this.lastError = errText(e);
      throw e;
    }
  }

  private sent: number[] = [];
  private nextBulk = 0;
  /** Schwab allows about 120 requests a minute for each app: stay under it. Scans and backtests are spaced out so live prices keep their share. */
  private async slot(bulk: boolean) {
    if (bulk) {
      const at = Math.max(Date.now(), this.nextBulk);
      this.nextBulk = at + BULK_GAP_MS;
      if (at > Date.now()) await wait(at - Date.now());
    }
    for (;;) {
      const now = Date.now();
      this.sent = this.sent.filter((t) => now - t < 60_000);
      const max = bulk ? BULK_MAX : MAX_PER_MINUTE;
      if (this.sent.length < max) break;
      await wait(Math.max(20, this.sent[this.sent.length - max] + 60_000 - now + 20));
    }
    this.sent.push(Date.now());
  }

  private cache = new Map<string, { until: number; value: Promise<any> }>();
  /** The same question asked again within moments (several panels, a one-second poll) is answered once */
  async get(pathname: string, params: Params = {}, bulk = false): Promise<any> {
    const key = `${pathname}?${JSON.stringify({ ...params, startDate: Math.round(Number(params.startDate ?? 0) / 3_600_000), endDate: 0 })}`;
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.until > now) return hit.value;
    const value = this.request(pathname, params, bulk);
    const entry = { until: Infinity, value };
    this.cache.set(key, entry);
    try {
      const v = await value;
      entry.until = Date.now() + (TTL[pathname] ?? 0);
      return v;
    } catch (e) {
      this.cache.delete(key);
      throw e;
    } finally {
      if (this.cache.size > 150) for (const [k, c] of this.cache) if (c.until <= Date.now() || this.cache.size > 300) this.cache.delete(k);
    }
  }

  private async request(pathname: string, params: Params, bulk: boolean, retried = false): Promise<any> {
    await this.slot(bulk);
    const token = await this.accessToken();
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
    const r = await this.fetcher(`${API}/marketdata/v1${pathname}${qs ? `?${qs}` : ''}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (r.status === 429 && !retried) {
      await wait(5000);
      return this.request(pathname, params, bulk, true);
    }
    if (r.status === 401) {
      this.s.accessExp = 0;
      throw new Error('Schwab refused the request (401): reconnect on the Schwab screen');
    }
    if (!r.ok) throw new Error(`Schwab answered ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r.json();
  }
}

// ---- data routes ----------------------------------------------------------------------------------------------------------------

/** Listens on https://127.0.0.1:8182/callback (loopback only, self-signed certificate kept in data/) so Schwab's redirect finishes the login without any copying */
export async function startCallbackServer(client: SchwabClient, dir = path.join(process.cwd(), 'data')): Promise<https.Server | null> {
  try {
    const certFile = path.join(dir, 'schwab-cert.json');
    let pems: { private: string; cert: string } | null = null;
    try { pems = JSON.parse(fs.readFileSync(certFile, 'utf8')); } catch { /* make one */ }
    if (!pems) {
      const { generate } = await import('selfsigned');
      const g = await generate([{ name: 'commonName', value: '127.0.0.1' }], { days: 3650, keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }] } as any);
      pems = { private: g.private, cert: g.cert };
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(certFile, JSON.stringify(pems), { mode: 0o600 });
    }
    const page = (ok: boolean, text: string) => `<!doctype html><meta charset=utf-8><title>U-TradeX · Schwab</title><body style="font-family:system-ui;background:#0d1030;color:#e0e0e0;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center;max-width:420px"><h2 style="color:${ok ? '#26a69a' : '#ef5350'}">${ok ? 'Schwab connected' : 'Schwab login failed'}</h2><p>${text.replace(/[<>&]/g, '')}</p><p style="color:#8a8fb5">${ok ? 'You can close this tab and go back to U-TradeX.' : 'Go back to U-TradeX and try again.'}</p></div><script>${ok ? 'setTimeout(()=>window.close(),1500)' : ''}</script>`;
    const server = https.createServer({ key: pems.private, cert: pems.cert }, async (req, res) => {
      const u = new URL(req.url ?? '/', AUTO_CALLBACK);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (u.pathname !== '/callback') { res.statusCode = 404; res.end(page(false, 'Not found')); return; }
      const code = u.searchParams.get('code');
      if (!code) { res.statusCode = 400; res.end(page(false, u.searchParams.get('error_description') || 'Schwab sent no login code')); return; }
      try {
        await client.connect(code);
        res.end(page(true, 'The app now has your Schwab market-data login.'));
      } catch (e) {
        res.statusCode = 400;
        res.end(page(false, errText(e)));
      }
    });
    server.on('error', (e) => { client.autoListening = false; console.warn(`[schwab] callback listener not started: ${errText(e)}`); });
    server.listen(AUTO_CALLBACK_PORT, '127.0.0.1', () => { client.autoListening = true; console.log(`[schwab] login callback listening on ${AUTO_CALLBACK} (this computer only)`); });
    return server;
  } catch (e) {
    console.warn(`[schwab] automatic login capture unavailable (${errText(e)}): paste the address in the Schwab screen instead`);
    return null;
  }
}

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const toSchwabQuoteBody = (symbol: string, q: any, now = Date.now()) => {
  const name = typeof q?.reference?.description === 'string' ? q.reference.description : undefined;
  const quote = q?.quote ?? {};
  const price = n(quote.lastPrice) ?? n(quote.mark) ?? n(quote.closePrice);
  if (!price || price <= 0) return null;
  const prev = n(quote.closePrice);
  return {
    symbol,
    name,
    price,
    marketState: 'REGULAR',
    timestamp: n(quote.quoteTime) ?? now,
    source: 'schwab' as const,
    regularPrice: price,
    regularChange: n(quote.netChange) ?? (prev ? price - prev : null),
    regularChangePercent: n(quote.netPercentChange) ?? (prev ? ((price - prev) / prev) * 100 : null),
    previousClose: prev,
    bid: n(quote.bidPrice),
    ask: n(quote.askPrice),
    preMarketPrice: null, preMarketChange: null, preMarketChangePercent: null,
    postMarketPrice: null, postMarketChange: null, postMarketChangePercent: null,
  };
};

const FREQ: Record<string, { type: 'minute' | 'daily' | 'weekly' | 'monthly'; freq: number; ms: number; agg?: number }> = {
  '1m': { type: 'minute', freq: 1, ms: 60_000 },
  '2m': { type: 'minute', freq: 1, ms: 60_000, agg: 120_000 },
  '5m': { type: 'minute', freq: 5, ms: 300_000 },
  '10m': { type: 'minute', freq: 10, ms: 600_000 },
  '15m': { type: 'minute', freq: 15, ms: 900_000 },
  '30m': { type: 'minute', freq: 30, ms: 1_800_000 },
  '1h': { type: 'minute', freq: 30, ms: 1_800_000, agg: 3_600_000 },
  '60m': { type: 'minute', freq: 30, ms: 1_800_000, agg: 3_600_000 },
  '4h': { type: 'minute', freq: 30, ms: 1_800_000, agg: 14_400_000 },
  '1d': { type: 'daily', freq: 1, ms: 86_400_000 },
  '1wk': { type: 'weekly', freq: 1, ms: 7 * 86_400_000 },
  '1mo': { type: 'monthly', freq: 1, ms: 30 * 86_400_000 },
};

const rangeDays = (range: string, now: number): number => {
  const d: Record<string, number> = { '1d': 5, '5d': 9, '1mo': 31, '3mo': 93, '6mo': 184, '1y': 367, '2y': 732, '5y': 1828, '10y': 3654, max: 7300 };
  if (range === 'ytd') return Math.ceil((now - Date.UTC(new Date(now).getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
  return d[range] ?? 31;
};

const aggregate = (bars: Bar[], ms: number): Bar[] => {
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

const etDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** Futures that trade while the cash index is closed (the overnight overlay) */
export const FUTURES: Record<string, { sym: string; name: string }> = {
  $SPX: { sym: '/ES', name: 'ES' },
  $NDX: { sym: '/NQ', name: 'NQ' },
  $DJI: { sym: '/YM', name: 'YM' },
  $RUT: { sym: '/RTY', name: 'RTY' },
};

/**
 * Candles of the futures where the index has none (before the open, after the close, overnight), shifted by the gap between
 * the two at the nearest candle both have, so the line carries on from the index instead of jumping by the futures basis.
 */
export const overlayFutures = (idx: Bar[], fut: Bar[], ms: number): { bars: Bar[]; added: number } => {
  if (!idx.length || !fut.length) return { bars: idx, added: 0 };
  const have = new Set(idx.map((b) => b.time));
  const futAt = new Map(fut.map((b) => [b.time, b]));
  const from = idx[0].time - 5.5 * 3_600_000; // the pre-market of the first day shown
  const offsetFor = new Map<number, number | null>();
  const anchorOffset = (t: number): number | null => {
    let a: Bar | undefined;
    for (let i = idx.length - 1; i >= 0; i--) if (idx[i].time <= t && futAt.has(idx[i].time)) { a = idx[i]; break; }
    a ??= idx.find((b) => futAt.has(b.time));
    if (!a) return null;
    if (!offsetFor.has(a.time)) offsetFor.set(a.time, a.close - futAt.get(a.time)!.close);
    return offsetFor.get(a.time)!;
  };
  const extra: Bar[] = [];
  for (const f of fut) {
    if (have.has(f.time) || f.time < from) continue;
    const off = anchorOffset(f.time);
    if (off === null) continue;
    extra.push({ time: f.time, open: f.open + off, high: f.high + off, low: f.low + off, close: f.close + off, volume: f.volume });
  }
  void ms;
  return { bars: [...idx, ...extra].sort((a, b) => a.time - b.time), added: extra.length };
};

export const schwabCandles = async (client: SchwabClient, sym: string, interval: string, range: string, prepost: boolean, now = Date.now(), overlay?: { added: number }, bulk = false): Promise<Bar[]> => {
  const spec = FREQ[interval];
  if (!spec) throw new Error(`Schwab has no ${interval} candles`);
  const j = await client.get('/pricehistory', {
    symbol: sym,
    frequencyType: spec.type,
    frequency: spec.freq,
    startDate: now - rangeDays(range, now) * 86_400_000,
    endDate: now,
    needExtendedHoursData: prepost && spec.type === 'minute',
  }, bulk);
  let bars: Bar[] = (j?.candles ?? [])
    .filter((c: any) => n(c.open) !== null && n(c.close) !== null && n(c.datetime) !== null)
    .map((c: any) => ({ time: c.datetime, open: c.open, high: c.high, low: c.low, close: c.close, volume: n(c.volume) ?? 0 }));
  // the chart needs strictly increasing times: Schwab can return extended-hours candles out of order or twice
  bars.sort((a, b) => a.time - b.time);
  bars = bars.filter((b, i) => i === 0 || b.time !== bars[i - 1].time);
  // "1d" is the latest trading day, not five days of minutes
  if (range === '1d' && spec.type === 'minute' && bars.length) {
    const day = etDay(bars[bars.length - 1].time);
    bars = bars.filter((b) => etDay(b.time) === day);
  }
  // after-hours and overnight: the index has no candles then, so the futures fill in (rebased onto the index)
  const fut = FUTURES[sym];
  if (fut && overlay && prepost && spec.type === 'minute' && bars.length) {
    try {
      const f = await client.get('/pricehistory', { symbol: fut.sym, frequencyType: 'minute', frequency: spec.freq, startDate: bars[0].time - 6 * 3_600_000, endDate: now, needExtendedHoursData: true });
      const fb: Bar[] = (f?.candles ?? [])
        .filter((c: any) => n(c.open) !== null && n(c.close) !== null && n(c.datetime) !== null)
        .map((c: any) => ({ time: c.datetime, open: c.open, high: c.high, low: c.low, close: c.close, volume: n(c.volume) ?? 0 }))
        .sort((a: Bar, b: Bar) => a.time - b.time);
      const o = overlayFutures(bars, fb.filter((b, i) => i === 0 || b.time !== fb[i - 1].time), spec.ms);
      bars = o.bars;
      overlay.added = o.added;
    } catch (e) {
      console.warn(`[schwab] ${fut.sym} overnight overlay unavailable: ${errText(e)}`);
    }
  }
  if (spec.agg) bars = aggregate(bars, spec.agg);
  return bars;
};

const toChainRows = (map: any, spot: number, call: boolean, expiry: string) => {
  const rows: any[] = [];
  for (const [key, strikes] of Object.entries<any>(map ?? {})) {
    if (!key.startsWith(expiry)) continue;
    for (const [k, list] of Object.entries<any>(strikes)) {
      const c = list?.[0];
      if (!c) continue;
      const strike = Number(k);
      rows.push({
        strike,
        lastPrice: n(c.last) ?? 0,
        bid: n(c.bid) ?? 0,
        ask: n(c.ask) ?? 0,
        volume: n(c.totalVolume) ?? 0,
        openInterest: n(c.openInterest) ?? 0,
        impliedVolatility: (n(c.volatility) ?? 0) / 100, // Schwab reports percent
        delta: n(c.delta) ?? undefined,
        gamma: n(c.gamma) ?? undefined,
        vega: n(c.vega) ?? undefined,
        inTheMoney: spot ? (call ? spot > strike : spot < strike) : !!c.inTheMoney,
      });
    }
  }
  return rows.sort((a, b) => a.strike - b.strike);
};

const basisCache = new Map<string, { at: number; basis: number }>();
/** index minus futures at the last candle both have (cached five minutes) */
const futuresBasis = async (client: SchwabClient, sym: string): Promise<number | null> => {
  const hit = basisCache.get(sym);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.basis;
  const ov = { added: 0 };
  const now = Date.now();
  const idx = await schwabCandles(client, sym, '5m', '5d', false, now);
  const fut = await schwabCandles(client, FUTURES[sym].sym, '5m', '5d', true, now);
  const futAt = new Map(fut.map((b) => [b.time, b]));
  void ov;
  for (let i = idx.length - 1; i >= 0; i--) {
    const f = futAt.get(idx[i].time);
    if (f) { const basis = idx[i].close - f.close; basisCache.set(sym, { at: Date.now(), basis }); return basis; }
  }
  return null;
};

/** Outside regular hours the index does not move: show the futures' move (rebased onto the index) in the right session slot */
const addOvernight = async (client: SchwabClient, sym: string, body: any): Promise<void> => {
  const session = sessionAt(Date.now());
  if (session === 'regular') return;
  try {
    const fut = FUTURES[sym];
    const q = await client.get('/quotes', { symbols: fut.sym, fields: 'quote' });
    const last = n(q?.[fut.sym]?.quote?.lastPrice) ?? n(q?.[fut.sym]?.quote?.mark);
    const basis = await futuresBasis(client, sym);
    if (!last || basis === null) return;
    const level = last + basis;
    const change = level - body.price;
    const pct = body.price ? (change / body.price) * 100 : 0;
    if (session === 'pre') Object.assign(body, { preMarketPrice: level, preMarketChange: change, preMarketChangePercent: pct, marketState: 'PRE' });
    else if (session === 'post') Object.assign(body, { postMarketPrice: level, postMarketChange: change, postMarketChangePercent: pct, marketState: 'POST' });
    else Object.assign(body, { overnightPrice: level, overnightChange: change, overnightChangePercent: pct, marketState: session === 'overnight' ? 'OVERNIGHT' : 'CLOSED' });
    body.price = level;
    body.overlay = `${fut.name} futures`;
  } catch (e) {
    console.warn(`[schwab] overnight level unavailable: ${errText(e)}`);
  }
};

const KEEP_UPPER = new Set(['ETF', 'ETN', 'ADR', 'LLC', 'LP', 'USA', 'US', 'UK', 'AI', 'REIT', 'SPDR', 'ARK', 'ETFS', 'IBM', 'AMD', 'NVIDIA', 'II', 'III', 'IV', 'SA', 'NV', 'PLC', 'AG', 'SE']);
const DOTTED: Record<string, string> = { INC: 'Inc.', CORP: 'Corp.', CO: 'Co.', LTD: 'Ltd.', CORPORATION: 'Corporation', COMPANY: 'Company' };
/** Schwab's description ("APPLE INC") as a readable company name ("Apple Inc.") */
export const tidyName = (raw: string): string => {
  const t = raw.trim().replace(/\s+/g, ' ');
  const shout = t === t.toUpperCase();
  return t.split(' ').map((w) => {
    const u = w.toUpperCase().replace(/[.,]$/, '');
    const comma = /,$/.test(w) ? ',' : '';
    if (DOTTED[u]) return DOTTED[u] + comma;
    if (!shout) return w;
    if (/[&0-9]/.test(w)) return w;
    if (KEEP_UPPER.has(u)) return u === 'NVIDIA' ? 'NVIDIA' : w;
    return w.charAt(0) + w.slice(1).toLowerCase();
  }).join(' ');
};

const fullNames = new Map<string, string>();

/** Answers index quotes, candles and option chains from Schwab when it is connected; everything else (and any Schwab failure) falls through */
export function withSchwab(route: RouteFn, client: SchwabClient): RouteFn {
  const body = (error: string): ApiResult => ({ status: 503, body: { error } });
  return async (p, query) => {
    const name = p.replace(/^\/+|\/+$/g, '');
    // /api/name?symbol=AAPL: the company's full name from Schwab ("Apple Inc."), for any stock while Schwab is connected
    if (name === 'name') {
      const t = (query.symbol ?? '').trim().toUpperCase().replace(/^\^/, '');
      if (!client.connected || !/^[A-Z][A-Z.\-]{0,5}$/.test(t)) return { status: 404, body: { error: 'no name available' } };
      const known = fullNames.get(t);
      if (known) return { status: 200, body: { symbol: t, name: known }, cacheSeconds: 3600 };
      try {
        const j = await client.get('/quotes', { symbols: t, fields: 'reference' });
        const d = j?.[t]?.reference?.description;
        if (typeof d === 'string' && d.trim()) {
          const nm = tidyName(d);
          fullNames.set(t, nm);
          return { status: 200, body: { symbol: t, name: nm }, cacheSeconds: 3600 };
        }
      } catch (e) {
        client.lastError = errText(e);
      }
      return { status: 404, body: { error: 'no name available' } };
    }
    // scans and backtests ask for hundreds of symbols: Schwab serves those, Moomoo has only a few candle slots
    if (name === 'chart' && (query.yahoo === '1' || query.scan === '1') && client.connected) {
      const s = toSchwabSymbol(query.symbol);
      if (s) {
        try {
          const bars = await schwabCandles(client, s, query.interval ?? '5m', query.range ?? '1d', query.prepost === 'true', Date.now(), undefined, true);
          if (bars.length) return { status: 200, body: { symbol: query.symbol, bars, source: 'schwab' }, cacheSeconds: 1 };
        } catch (e) {
          client.lastError = errText(e);
        }
      }
    }
    const sym = schwabSymbol(query.symbol);
    if (!sym || !client.connected) return route(p, query);
    try {
      if (name === 'quote') {
        const j = await client.get('/quotes', { symbols: sym, fields: 'quote,reference' });
        const b: any = toSchwabQuoteBody(query.symbol!.trim(), j?.[sym]);
        if (b && FUTURES[sym] && query.prepost === 'true') await addOvernight(client, sym, b);
        if (b) return { status: 200, body: b, cacheSeconds: 1 };
        client.lastError = `Schwab returned no price for ${sym}`;
      } else if (name === 'chart') {
        const ov = { added: 0 };
        const bars = await schwabCandles(client, sym, query.interval ?? '5m', query.range ?? '1d', query.prepost === 'true', Date.now(), ov);
        if (bars.length) return { status: 200, body: { symbol: query.symbol, bars, source: ov.added ? 'schwab+futures' : 'schwab', ...(ov.added ? { overlay: `${FUTURES[sym].name} futures` } : {}) }, cacheSeconds: 1 };
        client.lastError = `Schwab returned no candles for ${sym}`;
      }
    } catch (e) {
      client.lastError = errText(e);
      console.warn(`[schwab] ${name} ${query.symbol}: ${client.lastError}`);
      return body(`Schwab: ${client.lastError}`);
    }
    // options: Moomoo first (it serves index chains), Schwab when Moomoo cannot
    if (name === 'options' || name === 'options/expirations') {
      const first = await route(p, query);
      if (first.status === 200) return first;
      try {
        const ex = await client.get('/expirationchain', { symbol: sym });
        const dates: string[] = (ex?.expirationList ?? []).map((x: any) => String(x.expirationDate)).filter(Boolean).sort();
        if (name === 'options/expirations') return { status: 200, body: { expirations: dates, source: 'schwab' }, cacheSeconds: 60 };
        const expiry = query.date && dates.includes(query.date.slice(0, 10)) ? query.date.slice(0, 10) : dates.find((d) => d >= etDay(Date.now())) ?? dates[0];
        if (!expiry) return first;
        const j = await client.get('/chains', { symbol: sym, contractType: 'ALL', strikeCount: 80, fromDate: expiry, toDate: expiry, includeUnderlyingQuote: true });
        const spot = n(j?.underlyingPrice) ?? n(j?.underlying?.last) ?? 0;
        return { status: 200, body: { chains: [{ expirationDate: expiry, calls: toChainRows(j?.callExpDateMap, spot, true, expiry), puts: toChainRows(j?.putExpDateMap, spot, false, expiry), spot: spot || undefined }], source: 'schwab' }, cacheSeconds: 4 };
      } catch (e) {
        client.lastError = errText(e);
        return first;
      }
    }
    return route(p, query);
  };
}

/** /api/schwab/* : the setup screen. Local-only: refused when the request came through a tunnel (forwarded header) or from another computer */
export async function handleSchwabAdmin(client: SchwabClient, sub: string, method: string, bodyText: string, headers: Record<string, any>, remote: string | undefined): Promise<ApiResult> {
  const local = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote ?? '') && !headers['x-forwarded-for'] && !headers['cf-connecting-ip'];
  if (!local) return { status: 403, body: { error: 'The Schwab setup screen only works on the computer running the app' } };
  try {
    if (sub === 'status') return { status: 200, body: client.status() };
    if (method !== 'POST') return { status: 405, body: { error: 'POST only' } };
    const data = bodyText ? JSON.parse(bodyText) : {};
    if (sub === 'config') {
      client.save(String(data.appKey ?? ''), String(data.appSecret ?? ''), String(data.callback ?? ''));
      return { status: 200, body: { ...client.status(), authUrl: client.authUrl() } };
    }
    if (sub === 'authurl') return { status: 200, body: { authUrl: client.authUrl() } };
    if (sub === 'connect') {
      await client.connect(String(data.pasted ?? ''));
      return { status: 200, body: client.status() };
    }
    if (sub === 'disconnect') {
      client.disconnect();
      return { status: 200, body: client.status() };
    }
    return { status: 404, body: { error: 'Unknown Schwab endpoint' } };
  } catch (e) {
    return { status: 400, body: { error: errText(e) } };
  }
}

// ---- Schwab as the only source: every stock, ETF, index and future the app asks for ----------------------------------------------

/** The app's symbol (AAPL, ^GSPC, ES=F) as Schwab writes it ($SPX, /ES) */
export const toSchwabSymbol = (s: string | undefined): string | null => {
  const t = (s ?? '').trim().toUpperCase();
  if (!t) return null;
  const idx = schwabSymbol(t);
  if (idx) return idx;
  if (/^[A-Z]{1,3}=F$/.test(t)) return `/${t.slice(0, -2)}`;
  if (/^\^/.test(t)) return null;
  return /^[A-Z][A-Z.\-]{0,9}$/.test(t) ? t.replace('-', '/') : null;
};

/** A trade as Schwab reports it, with its time in ms (null when the time is missing) */
interface Trade { price: number; at: number | null }
const tradeOf = (price: unknown, at: unknown): Trade | null => {
  const p = n(price), t = n(at);
  return p !== null && p > 0 ? { price: p, at: t && t > 0 ? (t < 1e12 ? t * 1000 : t) : null } : null;
};

const FAR = 0.01;
const far = (a: number, b: number) => Math.abs(a / b - 1) > FAR;
/** Within 1% of the middle of the current bid and ask, or between them when they are further apart */
const nearQuote = (price: number, quote: any): boolean => {
  const bid = n(quote?.bidPrice), ask = n(quote?.askPrice);
  if (!bid || !ask || bid <= 0 || ask < bid) return false;
  return !far(price, (bid + ask) / 2) || (price >= bid && price <= ask);
};

/**
 * One Schwab quote, shaped like the /api/quote response. The reply holds up to three "last prices" (the quote's own, the regular
 * session's and the extended session's) and an old one is not cleared: after the close, "extended" can still hold a trade from the
 * morning. So outside regular hours the newest trade wins, by its time, and it is filed under the session it was made in. The time
 * alone is not proof either: the extended trade only counts when it is near the current bid and ask.
 * `candle` is the latest one-minute close, for when no reported trade is recent; with `trustCandle` it is the price.
 */
export const stockBody = (symbol: string, q: any, prepost: boolean, now = Date.now(), candle: Trade | null = null, trustCandle = false) => {
  const quote = q?.quote ?? {};
  const session = sessionAt(now);
  const open = session === 'regular';
  const last = tradeOf(quote.lastPrice, quote.tradeTime) ?? tradeOf(quote.mark, null) ?? tradeOf(quote.closePrice, null);
  if (!last) return null;
  const reg = tradeOf(q?.regular?.regularMarketLastPrice, q?.regular?.regularMarketTradeTime);
  const regular = open ? last.price : reg?.price ?? last.price;
  const prev = n(quote.closePrice);
  const regChange = open || !reg ? n(quote.netChange) : n(q.regular.regularMarketNetChange);
  const change = regChange ?? (prev ? regular - prev : null);
  let newest = last;
  if (!open) {
    const ext = tradeOf(q?.extended?.lastPrice, q?.extended?.tradeTime);
    for (const t of [reg, ext && nearQuote(ext.price, quote) ? ext : null, candle]) {
      if (t && t.at !== null && t.at <= now + 60_000 && t.at > (newest.at ?? 0)) newest = t;
    }
    if (trustCandle && candle) newest = candle;
  }
  const body: any = {
    symbol,
    name: typeof q?.reference?.description === 'string' ? tidyName(q.reference.description) : undefined,
    price: prepost ? newest.price : regular,
    marketState: open ? 'REGULAR' : session === 'pre' ? 'PRE' : session === 'post' ? 'POST' : session === 'overnight' ? 'OVERNIGHT' : 'CLOSED',
    timestamp: newest.at ?? n(quote.quoteTime) ?? now,
    source: 'schwab' as const,
    regularPrice: regular,
    regularChange: change,
    regularChangePercent: change !== null && regular - change > 0 ? (change / (regular - change)) * 100 : null,
    previousClose: prev,
    preMarketPrice: null, preMarketChange: null, preMarketChangePercent: null,
    postMarketPrice: null, postMarketChange: null, postMarketChangePercent: null,
  };
  // futures and indices have no separate sessions here
  const slot = open || newest.at === null || /^\^|=F$/.test(symbol) ? null
    : ({ pre: 'preMarket', post: 'postMarket', overnight: 'overnight' } as Record<string, string>)[sessionAt(newest.at)];
  if (slot) {
    const chg = newest.price - regular;
    body[`${slot}Price`] = newest.price;
    body[`${slot}Change`] = chg;
    body[`${slot}ChangePercent`] = (chg / regular) * 100;
  }
  return body;
};

/** Moomoo off: Schwab answers quotes, candles and option chains for any symbol; everything else says so (no Yahoo, no OpenD) */
export function withSchwabOnly(client: SchwabClient): RouteFn {
  const no = (error: string): ApiResult => ({ status: 503, body: { error } });
  const names = new Map<string, string>();
  // asked at most every 15 s for a symbol, so a quiet stock does not use up Schwab's request limit
  const minutes = new Map<string, { asked: number; trade: Trade | null }>();
  /** Since when a symbol's reported price has been far from its candles */
  const apart = new Map<string, number>();
  const latestMinute = async (sym: string): Promise<Trade | null> => {
    const had = minutes.get(sym);
    if (had && Date.now() - had.asked < 15_000) return had.trade;
    if (minutes.size > 200) minutes.clear();
    const entry = { asked: Date.now(), trade: had?.trade ?? null };
    minutes.set(sym, entry);
    try {
      const bar = (await schwabCandles(client, sym, '1m', '1d', true)).at(-1);
      if (bar) entry.trade = { price: bar.close, at: bar.time };
    } catch { /* the quote's own price stays */ }
    return entry.trade;
  };
  return async (p, query) => {
    const name = p.replace(/^\/+|\/+$/g, '');
    if (!client.connected) return no('Schwab: not connected (Data menu > Schwab login)');
    try {
      if (name === 'quote') {
        const sym = toSchwabSymbol(query.symbol);
        if (!sym) return no(`Schwab has no quote for ${query.symbol}`);
        const j = await client.get('/quotes', { symbols: sym, fields: 'quote,reference,extended,regular' });
        const prepost = query.prepost === 'true';
        let b = stockBody(query.symbol!.trim(), j?.[sym], prepost);
        // outside regular hours the one-minute candles check the price: they may know a newer trade, and a price that stays far from
        // them is an old one. A real jump shows in the candles within a minute or so; until then the bid and ask vouch for it.
        const session = sessionAt(Date.now());
        if (b && prepost && !/^[$/]/.test(sym) && session !== 'regular' && session !== 'closed') {
          const c = await latestMinute(sym);
          const fresh = !!c && Date.now() - c.at! < 300_000;
          if (!fresh || !far(b.price, c.price)) apart.delete(sym);
          else if (!apart.has(sym)) apart.set(sym, Date.now());
          const wrong = fresh && far(b.price, c.price) && (!nearQuote(b.price, j[sym].quote) || Date.now() - apart.get(sym)! > 90_000);
          if (c && (wrong || Date.now() - b.timestamp > 120_000)) b = stockBody(query.symbol!.trim(), j?.[sym], prepost, Date.now(), c, wrong);
        }
        return b ? { status: 200, body: b, cacheSeconds: 1 } : no(`Schwab returned no price for ${query.symbol}`);
      }
      if (name === 'quotes') {
        const asked = [...new Set((query.symbols ?? '').split(',').map((x) => x.trim()).filter(Boolean))];
        const map = new Map<string, string>(); // schwab symbol -> app symbol
        for (const a of asked) { const s = toSchwabSymbol(a); if (s) map.set(s, a); }
        const quotes: any[] = [];
        const keys = [...map.keys()];
        for (let i = 0; i < keys.length; i += 100) {
          const j = await client.get('/quotes', { symbols: keys.slice(i, i + 100).join(','), fields: 'quote,reference,extended,regular' });
          for (const k of keys.slice(i, i + 100)) {
            const b = stockBody(map.get(k)!, j?.[k], false);
            if (!b) continue;
            quotes.push({ symbol: map.get(k), name: b.name ?? names.get(k) ?? '', price: b.regularPrice, change: b.regularChange, changePercent: b.regularChangePercent, marketState: b.marketState, preMarketPrice: b.preMarketPrice, preMarketChangePercent: b.preMarketChangePercent, postMarketPrice: b.postMarketPrice, postMarketChangePercent: b.postMarketChangePercent, overnightPrice: b.overnightPrice ?? null, overnightChangePercent: b.overnightChangePercent ?? null, source: 'schwab' });
          }
        }
        return { status: 200, body: { quotes, missing: asked.filter((a) => !quotes.some((q) => q.symbol === a)) }, cacheSeconds: 2 };
      }
      if (name === 'chart') {
        const sym = toSchwabSymbol(query.symbol);
        if (!sym) return no(`Schwab has no candles for ${query.symbol}`);
        const ov = { added: 0 };
        const bars = await schwabCandles(client, sym, query.interval ?? '5m', query.range ?? '1d', query.prepost === 'true', Date.now(), ov, query.yahoo === '1' || query.scan === '1');
        if (!bars.length) return no(`Schwab returned no candles for ${query.symbol}`);
        return { status: 200, body: { symbol: query.symbol, bars, source: ov.added ? 'schwab+futures' : 'schwab', ...(ov.added ? { overlay: `${FUTURES[sym].name} futures` } : {}) }, cacheSeconds: 1 };
      }
      if (name === 'options' || name === 'options/expirations') {
        const sym = toSchwabSymbol(query.symbol);
        if (!sym || sym.startsWith('/')) return no(`Schwab has no options for ${query.symbol}`);
        const ex = await client.get('/expirationchain', { symbol: sym });
        const dates: string[] = (ex?.expirationList ?? []).map((x: any) => String(x.expirationDate)).filter(Boolean).sort();
        if (name === 'options/expirations') return { status: 200, body: { expirations: dates, source: 'schwab' }, cacheSeconds: 60 };
        const expiry = query.date && dates.includes(query.date.slice(0, 10)) ? query.date.slice(0, 10) : dates.find((d) => d >= etDay(Date.now())) ?? dates[0];
        if (!expiry) return no(`Schwab lists no option expirations for ${query.symbol}`);
        const j = await client.get('/chains', { symbol: sym, contractType: 'ALL', strikeCount: 80, fromDate: expiry, toDate: expiry, includeUnderlyingQuote: true });
        const spot = n(j?.underlyingPrice) ?? n(j?.underlying?.last) ?? 0;
        return { status: 200, body: { chains: [{ expirationDate: expiry, calls: toChainRows(j?.callExpDateMap, spot, true, expiry), puts: toChainRows(j?.putExpDateMap, spot, false, expiry), spot: spot || undefined }], source: 'schwab' }, cacheSeconds: 4 };
      }
      if (name === 'optionquotes') {
        const wanted = (query.contracts ?? '').split(',').map((c) => c.trim()).filter(Boolean).slice(0, 40);
        const byChain = new Map<string, { sym: string; date: string }>();
        const parts = wanted.map((key) => {
          const [s, date, strike, type] = key.split('|');
          const sym = toSchwabSymbol(s);
          if (sym && /^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) byChain.set(`${sym}|${date}`, { sym, date });
          return { key, chain: `${sym}|${date}`, date, strike: Number(strike), call: type !== 'put' };
        });
        const chains = new Map<string, any>();
        await Promise.all([...byChain].map(async ([k, c]) => {
          // one bad contract must not take the others with it
          try { chains.set(k, await client.get('/chains', { symbol: c.sym, contractType: 'ALL', fromDate: c.date, toDate: c.date })); } catch (e) { client.lastError = errText(e); }
        }));
        const quotes = parts.flatMap((c) => {
          const j = chains.get(c.chain);
          const row = toChainRows(c.call ? j?.callExpDateMap : j?.putExpDateMap, 0, c.call, c.date).find((x) => Math.abs(x.strike - c.strike) < 0.001);
          if (!row) return [];
          const mark = row.bid > 0 && row.ask > 0 ? (row.bid + row.ask) / 2 : row.lastPrice;
          return [{ key: c.key, bid: row.bid, ask: row.ask, last: row.lastPrice, mark, iv: row.impliedVolatility }];
        });
        return { status: 200, body: { quotes, source: 'schwab' }, cacheSeconds: 2 };
      }
      if (name === 'scan') {
        const extra = (query.symbols ?? '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
        const map = new Map<string, string>();
        for (const a of new Set([...SCAN_UNIVERSE, ...extra])) { const s = toSchwabSymbol(a); if (s && !s.startsWith('$') && !s.startsWith('/')) map.set(s, a); }
        const keys = [...map.keys()];
        const session = sessionAt(Date.now());
        const rows: any[] = [];
        for (let i = 0; i < keys.length; i += 150) {
          const j = await client.get('/quotes', { symbols: keys.slice(i, i + 150).join(','), fields: 'quote,reference,extended,regular,fundamental' });
          for (const k of keys.slice(i, i + 150)) {
            const b = stockBody(map.get(k)!, j?.[k], true);
            if (!b) continue;
            const open = n(j[k].quote?.openPrice), vol = n(j[k].quote?.totalVolume), avg = n(j[k].fundamental?.avg10DaysVolume);
            const live = session === 'regular';
            rows.push({
              symbol: map.get(k), name: b.name ?? '', price: b.price, prevClose: b.previousClose,
              gapPct: live ? (open && b.previousClose ? (open / b.previousClose - 1) * 100 : null) : b.price !== b.regularPrice ? (b.price / b.regularPrice - 1) * 100 : null,
              dayPct: b.regularChangePercent, volumeRatio: live && vol && avg ? vol / avg : null, volume: vol, session: b.marketState, source: 'schwab',
            });
          }
        }
        if (!rows.length) return no('Schwab returned no quotes for the scan');
        return { status: 200, body: { rows, universe: map.size, source: 'schwab' }, cacheSeconds: 5 };
      }
      if (name === 'name') {
        const t = (query.symbol ?? '').trim().toUpperCase();
        const j = await client.get('/quotes', { symbols: t, fields: 'reference' });
        const d = j?.[t]?.reference?.description;
        return typeof d === 'string' ? { status: 200, body: { symbol: t, name: tidyName(d) }, cacheSeconds: 3600 } : no('no name available');
      }
    } catch (e) {
      client.lastError = errText(e);
      return no(`Schwab: ${client.lastError}`);
    }
    return no(`${name || 'this'} data is not offered while only Schwab is selected`);
  };
}
