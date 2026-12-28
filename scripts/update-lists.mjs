// Refreshes src/utils/indexLists.json, the stock lists the Air Gap scanner and the backtest use when Moomoo gives none:
//   npm run update-lists
// Russell 3000: the holdings file of the iShares Russell 3000 ETF (the fund holds most, not all, of the index).
// Also src/utils/sectors.json for the heat map: each S&P 500 company's GICS sector (Wikipedia) and its size (weight in the iShares fund).
// S&P 500 and Nasdaq-100: Wikipedia's component tables. Every ticker is checked against Nasdaq Trader's list of US-listed symbols.
import fs from 'node:fs';

const get = async (url, tries = 4) => {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (stock list updater)' }, signal: AbortSignal.timeout(60_000) });
  if (r.status === 429 && tries > 1) {
    await new Promise((ok) => setTimeout(ok, 8000));
    return get(url, tries - 1);
  }
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.text();
};
const wiki = (title) => get(`https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(title)}&action=raw`);

const [iwv, spWiki, ndxWiki, nasdaq, other] = await Promise.all([
  get('https://www.ishares.com/us/products/239714/ishares-russell-3000-etf/latest-holdings.csv'),
  wiki('List of S&P 500 companies'),
  wiki('List of NASDAQ-100 companies'),
  get('https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt'),
  get('https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt'),
]);

// what trades today, written the app's way (BRK.B is BRK-B)
const listed = new Set([...nasdaq.split('\n'), ...other.split('\n')].slice(1).map((l) => l.split('|')[0].trim().replace('.', '-')).filter((s) => /^[A-Z]{1,5}(-[A-Z])?$/.test(s)));
const dropped = [];
const known = (raw) => {
  const s = raw.trim().toUpperCase().replace(/[ .]/, '-');
  if (listed.has(s)) return s;
  const cls = `${s.slice(0, -1)}-${s.slice(-1)}`; // some files write BRKB
  if (listed.has(cls)) return cls;
  dropped.push(raw);
  return null;
};
const clean = (list) => [...new Set(list.map(known).filter(Boolean))];

const rows = iwv.split(/\r?\n/).map((l) => [...l.matchAll(/"([^"]*)"/g)].map((m) => m[1]));
const russell3000 = clean(rows.filter((c) => c[3] === 'Equity').map((c) => c[0])); // the file is sorted by weight, largest first
const asOf = iwv.match(/Fund Holdings as of,"([^"]+)"/)?.[1] ?? '';

const spTable = spWiki.slice(0, spWiki.search(/^==\s*Selected changes/m) >>> 0).replace(/<!--[^]*?-->/g, '');
const spRaw = [...spTable.matchAll(/^\|+\s*\{\{[^|{}]+\|([A-Z.]{1,6})\}\}/gm)].map((m) => m[1]);
// a row of the table: ticker, company, sector, ... each cell on a line of its own or split by ||
const sectorOf = new Map(spTable.split(/^\|-.*$/m).flatMap((row) => {
  const cells = row.split(/\n\||\|\|/).map((c) => c.replace(/^\|/, '').trim()).filter(Boolean);
  const i = cells.findIndex((c) => /^\{\{[^|{}]+\|[A-Z.]{1,6}\}\}$/.test(c));
  return i < 0 ? [] : [[cells[i].match(/\|([A-Z.]{1,6})\}/)[1], cells[i + 2]]];
}));
const ndxRaw = [...ndxWiki.matchAll(/^\|\s*([A-Z.]{1,6})\s*\|\|/gm)].map((m) => m[1]);
// largest first, so the big names are scanned first; names outside the Russell (foreign companies) follow
const rank = new Map(russell3000.map((s, i) => [s, i]));
const byWeight = (l) => clean(l).sort((a, b) => (rank.get(a) ?? 1e5) - (rank.get(b) ?? 1e5));
const sp500 = byWeight(spRaw), ndx = byWeight(ndxRaw);

const weightOf = new Map(rows.filter((c) => c[3] === 'Equity').map((c) => [known(c[0]), Number(c[5])]));
const sectors = {};
for (const raw of spRaw) {
  const s = known(raw), name = sectorOf.get(raw);
  if (s) (sectors[name] ??= []).push([s, Math.max(weightOf.get(s) ?? 0, 0.01)]);
}
for (const l of Object.values(sectors)) l.sort((a, b) => b[1] - a[1]);
if (Object.keys(sectors).length !== 11 || sectors.undefined) throw new Error(`Expected the 11 GICS sectors, got: ${Object.keys(sectors).join(", ")}; without one: ${sectors.undefined}. Nothing was changed.`);

const inRange = (name, list, lo, hi) => { if (list.length < lo || list.length > hi) throw new Error(`${name}: ${list.length} symbols, expected ${lo} to ${hi}. Nothing was changed.`); };
inRange('S&P 500', sp500, 490, 510);
inRange('Nasdaq-100', ndx, 95, 106);
inRange('Russell 3000', russell3000, 2300, 3200);
if (!asOf) throw new Error('The iShares file has no date. Nothing was changed.');

const checked = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
fs.writeFileSync(new URL('../src/utils/indexLists.json', import.meta.url), `${JSON.stringify({ asOf: { russell3000: asOf, sp500: checked, ndx: checked }, ndx, sp500, russell3000 }).replace(/(\],|\},)/g, '$1\n')}\n`);
fs.writeFileSync(new URL('../src/utils/sectors.json', import.meta.url), `${JSON.stringify({ asOf: checked, sectors }).replace(/(\]\],)/g, '$1\n')}\n`);
console.log(`Nasdaq-100 ${ndx.length}, S&P 500 ${sp500.length}, Russell 3000 ${russell3000.length} (${asOf}). Not listed, left out: ${[...new Set(dropped)].join(' ') || 'none'}`);
