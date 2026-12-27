import { apiFetch } from '../cloud/bridge';
/** Names and logos for ticker symbols */

const INDEX_NAMES: Record<string, string> = {
  SPX: 'S&P 500 Index', GSPC: 'S&P 500 Index', XSP: 'Mini-SPX Index (1/10 of the S&P 500)',
  NDX: 'Nasdaq-100 Index', IXIC: 'Nasdaq Composite Index', COMPX: 'Nasdaq Composite Index',
  DJI: 'Dow Jones Industrial Average', RUT: 'Russell 2000 Index', VIX: 'Cboe Volatility Index',
  ES: 'E-mini S&P 500 futures', NQ: 'E-mini Nasdaq-100 futures', YM: 'E-mini Dow futures', RTY: 'E-mini Russell 2000 futures',
  GC: 'Gold futures', SI: 'Silver futures', CL: 'Crude oil futures', NG: 'Natural gas futures',
};

const clean = (s: string) => s.trim().toUpperCase().replace(/^\^/, '').replace(/=F$/, '');

/** Names the app has seen in quotes this session */
const seen = new Map<string, string>();
export const rememberName = (symbol: string, name: string | undefined | null) => {
  if (name && name.trim()) seen.set(clean(symbol), name.trim());
};

/** "Apple Inc." for AAPL (from a quote), or a fixed name for an index; '' when not known yet */
export const nameOf = (symbol: string): string => seen.get(clean(symbol)) ?? INDEX_NAMES[clean(symbol)] ?? '';

/** Indices, futures and options have no company logo */
export const hasLogo = (symbol: string): boolean => {
  const s = symbol.trim().toUpperCase();
  return /^[A-Z]{1,5}([.-][A-Z])?$/.test(s) && !(clean(s) in INDEX_NAMES);
};

/** Logo sources tried in order (free image services; the browser asks them for the ticker, nothing else) */
export const logoUrls = (symbol: string): string[] => {
  const s = clean(symbol);
  return [`https://financialmodelingprep.com/image-stock/${encodeURIComponent(s)}.png`, `https://assets.parqet.com/logos/symbol/${encodeURIComponent(s)}?format=png`];
};

// ---- full company names (Schwab, when connected: "Apple Inc."; otherwise the quote feed's shorter name) -------------------------------
const KEY = 'fullNames';
const stored = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const full: Record<string, string> = stored();
const asked = new Set<string>();
const listeners = new Set<() => void>();

export const fullNameOf = (symbol: string): string => full[clean(symbol)] ?? '';

/** Asks the app server once per symbol per session for the full name; remembered on this computer */
export const requestFullName = (symbol: string): void => {
  const s = clean(symbol);
  if (!hasLogo(s) || full[s] || asked.has(s)) return;
  asked.add(s);
  apiFetch(`name?symbol=${encodeURIComponent(s)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (j?.name) {
        full[s] = String(j.name);
        try { localStorage.setItem(KEY, JSON.stringify(full)); } catch { /* storage unavailable */ }
        listeners.forEach((f) => f());
      }
    })
    .catch(() => undefined);
};
export const onFullNames = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
