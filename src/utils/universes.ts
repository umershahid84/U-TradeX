import lists from './indexLists.json';

// Stock lists for the Air Gap scanner and the backtest, largest companies first. indexLists.json is refreshed with
// "npm run update-lists"; a ticker that no longer trades is skipped by the scan.
export const NASDAQ_100: string[] = lists.ndx;
export const SP_500: string[] = lists.sp500;
/** The holdings of the iShares Russell 3000 ETF: most, not all, of the index */
export const RUSSELL_3000: string[] = lists.russell3000;

export type UniverseId = 'ndx' | 'sp500' | 'both' | 'russell' | 'watchlist';

export const UNIVERSES: { id: UniverseId; label: string }[] = [
  { id: 'ndx', label: 'Nasdaq 100' },
  { id: 'sp500', label: 'S&P 500' },
  { id: 'both', label: 'Nasdaq 100 + S&P 500' },
  { id: 'russell', label: 'Russell 3000' },
  { id: 'watchlist', label: 'Watchlist' },
];

const RUSSELL_KEY = 'airGapRussell';

/** The user's own Russell 3000 list, when one was imported (it replaces the built-in one) */
export const loadRussell = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(RUSSELL_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
};

export const saveRussell = (symbols: string[]) => {
  try {
    localStorage.setItem(RUSSELL_KEY, JSON.stringify(symbols));
  } catch {
    /* storage unavailable */
  }
};

/**
 * Tickers from pasted text or a file: an iShares / Vanguard style holdings CSV (the Ticker column, equities only when
 * there is an asset class column) or any list separated by spaces, commas or lines.
 */
export const parseSymbolList = (text: string): string[] => {
  const clean = (s: string) => s.trim().replace(/^"|"$/g, '').toUpperCase().replace(/\./g, '-');
  const ok = (s: string) => /^[A-Z][A-Z0-9]{0,5}(-[A-Z])?$/.test(s);
  const lines = text.split(/\r?\n/);
  // a CSV with a header row naming a ticker column
  const split = (l: string) => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const hi = lines.findIndex((l) => /(^|,)\s*"?(ticker|symbol)"?\s*(,|$)/i.test(l));
  if (hi >= 0) {
    const head = split(lines[hi]).map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase());
    const ti = head.findIndex((c) => c === 'ticker' || c === 'symbol');
    const ai = head.findIndex((c) => c === 'asset class');
    const out: string[] = [];
    for (const l of lines.slice(hi + 1)) {
      const cells = split(l);
      if (cells.length <= ti) continue;
      if (ai >= 0 && !/equity/i.test(cells[ai] ?? '')) continue;
      const t = clean(cells[ti] ?? '');
      if (ok(t)) out.push(t);
    }
    if (out.length) return [...new Set(out)];
  }
  return [...new Set(text.split(/[\s,;]+/).map(clean).filter(ok))];
};

/** Lists fetched from Moomoo (by name) win over the built-in ones */
export type MoomooLists = Partial<Record<'ndx' | 'sp500' | 'russell3000', string[]>>;

export const universeSymbols = (id: UniverseId, watchlist: string[], russell: string[] = [], moomoo: MoomooLists = {}): string[] => {
  const ndx = moomoo.ndx ?? NASDAQ_100;
  const sp = moomoo.sp500 ?? SP_500;
  const list = id === 'ndx' ? ndx : id === 'sp500' ? sp : id === 'both' ? [...ndx, ...sp] : id === 'russell' ? russell.length ? russell : moomoo.russell3000 ?? RUSSELL_3000 : watchlist;
  return [...new Set(list.map((s) => s.toUpperCase()))];
};

export type ListInfo = Partial<Record<string, { source: 'moomoo' | 'fallback'; count: number; note?: string }>>;

/** One line under the list buttons: how many stocks are scanned and where the list comes from ('' for the watchlist) */
export const listNote = (id: UniverseId, info: ListInfo, russell: string[] = []): string => {
  if (id === 'watchlist') return '';
  if (id === 'russell' && russell.length) return `${russell.length.toLocaleString('en-US')} stocks, your own imported list`;
  const names = id === 'ndx' ? ['ndx'] : id === 'sp500' ? ['sp500'] : id === 'both' ? ['ndx', 'sp500'] : ['russell3000'];
  const built = (n: string) => (n === 'ndx' ? NASDAQ_100 : n === 'sp500' ? SP_500 : RUSSELL_3000);
  if (names.every((n) => info[n]?.source === 'moomoo')) return `List from Moomoo${names.length === 1 ? `: ${info[names[0]]!.count.toLocaleString('en-US')} stocks` : ''}`;
  if (names.some((n) => info[n]?.source === 'moomoo')) return 'Lists from Moomoo and the built-in ones';
  const count = new Set(names.flatMap(built)).size.toLocaleString('en-US');
  return id === 'russell'
    ? `${count} stocks: the holdings of the iShares Russell 3000 fund on ${lists.asOf.russell3000}`
    : `${count} stocks: ${id === 'both' ? 'both full lists' : 'the full list'}, updated ${lists.asOf.sp500}`;
};
