// Keeps this browser's saved data (localStorage) and the signed-in user's rows in step.
//
// The app itself goes on reading and writing localStorage; this watches the listed items and saves what changed. Each row has a rev. A save
// names the rev it started from, so a trade made on another device can never be written over: the paper account from the other device wins and
// the user is told. For settings the last change wins.
import { supabase } from './supabase';

export const ACCOUNT = 'paperTradingAccount';
const KEYS = [
  ACCOUNT, 'tpslLevels', 'watchlist', 'customIndicators', 'indicatorSelection', 'hiddenIndicators', 'alphaSignals', 'autoChart', 'autoPlanLayers', 'gapsCfg', 'logScale', 'planRiskPct',
  'pnlCardTheme', 'pnlCardAmounts', 'politicianMarkers', 'scanMinPrice', 'wsLocked', 'wsPreset', 'chartStyle', 'cloudInstances', 'orbBot', 'orbBotFired', 'orbBotOpen', 'airGapSettings',
  'airGapDashLayout', 'airGapDashLocked', 'airGapRussell', 'priceAlerts', 'uiSettings', 'drawStyles', 'drawMagnet',
];
const PREFIXES = ['appGrid:', 'airGapDashGrid:', 'drawings:'];
/** The open app takes these over from another device on its own (each listens for the 'storage' event) */
const LIVE = new Set([ACCOUNT, 'tpslLevels', 'watchlist', 'priceAlerts']);
/** The other device wins here: these belong to trades already made */
const CRITICAL = new Set([ACCOUNT, 'tpslLevels', 'orbBotFired', 'orbBotOpen']);

const META = 'cloud:meta';
const GUEST = 'cloud:guest';
const reserved = (k: string) => /^(cloud:|bridge:|sb-)/.test(k);
const synced = (k: string) => KEYS.includes(k) || PREFIXES.some((p) => k.startsWith(p));

interface Meta { userId: string; items: Record<string, { rev: number; sig: string }> }
interface Row { key: string; value: string; rev: number }

const allKeys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => !reserved(k));
const readMeta = (): Meta | null => {
  try { return JSON.parse(localStorage.getItem(META) ?? 'null'); } catch { return null; }
};
const writeMeta = (m: Meta) => localStorage.setItem(META, JSON.stringify(m));

/** What counts as a change. Prices move the account every few seconds; only trades and edits (its own rev) are worth saving. */
export const signature = (key: string, value: string): string => {
  if (key === ACCOUNT && value) {
    try {
      const a = JSON.parse(value);
      return `${a.rev ?? 0}|${a.balance}|${a.orders?.length}|${a.positions?.length}|${a.options?.length}`;
    } catch { /* fall through */ }
  }
  // short fingerprint: the value itself is already in localStorage
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = (Math.imul(h2, 33) + c) | 0;
  }
  return `${value.length}:${h1 >>> 0}:${h2 >>> 0}`;
};

export type SyncStatus = 'saved' | 'saving' | 'offline';
let status: SyncStatus = 'saved';
let notice = '';
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());
export const syncStatus = () => status;
export const syncNotice = () => notice;
/** Settings another device changed: shown after a refresh, which is the user's to choose. The app never reloads by itself for them. */
let waiting: Record<string, number> = {};
let later: Record<string, number> = {};
export const settingsWaiting = () => Object.keys(waiting).some((k) => later[k] !== waiting[k]);
export const settingsLater = () => { later = { ...waiting }; tell(); };
export const clearNotice = () => { notice = ''; tell(); };
export const onSync = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const setStatus = (s: SyncStatus) => { if (s !== status) { status = s; tell(); } };

const put = (key: string, value: string) => (value === '' ? localStorage.removeItem(key) : localStorage.setItem(key, value));

/** Takes a server row into this browser. The account gets a rev above ours, so every open tab accepts it. */
const adopt = (m: Meta, row: Row) => {
  let value = row.value;
  const old = localStorage.getItem(row.key);
  if (row.key === ACCOUNT && value) {
    try {
      const next = JSON.parse(value), mine = JSON.parse(old ?? '{}');
      if ((mine.rev ?? 0) >= (next.rev ?? 0) && signature(ACCOUNT, old ?? '') !== signature(ACCOUNT, value)) value = JSON.stringify({ ...next, rev: (mine.rev ?? 0) + 1 });
    } catch { /* unreadable: take it as it is */ }
  }
  put(row.key, value);
  m.items[row.key] = { rev: row.rev, sig: signature(row.key, value) };
  if (LIVE.has(row.key) && value !== old) window.dispatchEvent(new StorageEvent('storage', { key: row.key, newValue: value || null, oldValue: old }));
};

const fetchRows = async (keys?: string[]): Promise<Row[]> => {
  let q = supabase.from('user_state').select('key,value,rev');
  if (keys) q = q.in('key', keys);
  const { data, error } = await q;
  if (error) throw error;
  return data as Row[];
};

const save = async (key: string, value: string, base: number): Promise<number | null> => {
  const { data, error } = await supabase.rpc('save_state', { p_key: key, p_value: value, p_base_rev: base });
  if (error) throw error;
  const r = Array.isArray(data) ? data[0] : data;
  return r?.ok ? Number(r.new_rev) : null;
};

const dirtyKeys = (m: Meta) => {
  const keys = new Set([...KEYS, ...allKeys().filter(synced), ...Object.keys(m.items)]);
  return [...keys].filter((k) => {
    const v = localStorage.getItem(k) ?? '';
    const known = m.items[k];
    return known ? known.sig !== signature(k, v) : v !== '';
  });
};

const CHANGED_ELSEWHERE = 'Your paper account was changed on another device at the same time. This screen now shows that newer version, so the last trade or edit made here may need to be done again.';

/** Saves what changed here */
const push = async (m: Meta): Promise<void> => {
  for (const key of dirtyKeys(m)) {
    setStatus('saving');
    const value = localStorage.getItem(key) ?? '';
    const sig = signature(key, value);
    let rev = await save(key, value, m.items[key]?.rev ?? 0);
    if (rev === null) {
      const row = (await fetchRows([key]))[0];
      if (!row) {
        // the server has no such row any more: start it again
        delete m.items[key];
        writeMeta(m);
        continue;
      }
      if (signature(key, row.value) === sig) rev = row.rev;
      else if (CRITICAL.has(key)) {
        adopt(m, row);
        writeMeta(m);
        if (key === ACCOUNT) { notice = CHANGED_ELSEWHERE; tell(); }
        continue;
      } else rev = await save(key, value, row.rev);
      if (rev === null) continue; // again next time
    }
    m.items[key] = { rev, sig };
    writeMeta(m);
  }
};

/**
 * Takes what other devices saved. `opening`: the app is not open yet, so everything is taken. Otherwise only what the open app can take
 * over; with `look`, other settings that differ are noted for the user (settingsWaiting).
 */
const pull = async (m: Meta, opening: boolean, look = false): Promise<void> => {
  const { data, error } = await supabase.from('user_state').select('key,rev');
  if (error) throw error;
  const newer = (data as { key: string; rev: number }[]).filter((r) => r.rev !== (m.items[r.key]?.rev ?? 0) && synced(r.key) && (opening || look || LIVE.has(r.key))).map((r) => r.key);
  const dirty = new Set(dirtyKeys(m));
  const wait: Record<string, number> = {};
  if (newer.length) {
    // the account first: levels belong to positions
    const rows = (await fetchRows(newer)).sort((a, b) => Number(b.key === ACCOUNT) - Number(a.key === ACCOUNT));
    for (const row of rows) {
      if (dirty.has(row.key)) continue; // changed on both: push() settles it
      // its account is still to be settled: levels taken now would be dropped for want of their position
      if (row.key === 'tpslLevels' && dirty.has(ACCOUNT) && newer.includes(ACCOUNT)) continue;
      const same = signature(row.key, localStorage.getItem(row.key) ?? '') === signature(row.key, row.value);
      if (opening || same || LIVE.has(row.key)) adopt(m, row);
      else wait[row.key] = row.rev;
    }
    writeMeta(m);
  }
  if (look) {
    waiting = wait;
    tell();
  }
};

let userId = '';
let stopped = true;
/** One tab at a time; the others skip their turn */
const turn = async (work: (m: Meta) => Promise<void>): Promise<void> => {
  const run = async () => {
    const m = readMeta();
    if (stopped || !m || m.userId !== userId) return;
    try {
      await work(m);
      setStatus('saved');
    } catch (e) {
      console.warn('[sync]', e);
      setStatus('offline');
    }
  };
  if (!navigator.locks) return run();
  await navigator.locks.request('cloud-sync', { ifAvailable: true }, async (lock) => { if (lock) await run(); });
};

export const startSync = (user: string) => {
  userId = user;
  stopped = false;
  let busy = false;
  let lastPull = Date.now();
  const once = async (look: boolean, force = false) => {
    if (busy) return;
    busy = true;
    try {
      await turn(async (m) => {
        if (force || Date.now() - lastPull > 60_000) {
          lastPull = Date.now();
          await pull(m, false, look);
        }
        await push(m);
      });
    } finally {
      busy = false;
    }
  };
  const t = setInterval(() => { if (!document.hidden || dirtySoon()) void once(false); }, 2000);
  const dirtySoon = () => { const m = readMeta(); return !!m && dirtyKeys(m).length > 0; };
  const vis = () => void once(!document.hidden, !document.hidden);
  document.addEventListener('visibilitychange', vis);
  window.addEventListener('online', vis);
  return () => {
    stopped = true;
    clearInterval(t);
    document.removeEventListener('visibilitychange', vis);
    window.removeEventListener('online', vis);
  };
};

const clearLocal = () => {
  allKeys().forEach((k) => localStorage.removeItem(k));
  // a scan left running belongs to whoever was signed in
  ['airGapRunning', 'airGapKept', 'airGapDashOpen'].forEach((k) => sessionStorage.removeItem(k));
};

/** What this browser held before anyone signed in */
const guestData = (): Record<string, string> => {
  try { return JSON.parse(localStorage.getItem(GUEST) ?? '{}'); } catch { return {}; }
};

export type Start = { kind: 'ready' } | { kind: 'offer' };

/** Before the app opens: this browser gets the user's saved data. 'offer' = a new account, and this browser already holds a paper account. */
export const prepare = async (user: string): Promise<Start> => {
  const m = readMeta();
  if (m?.userId === user) {
    try {
      // the same person came back: what changed here while offline is saved, what changed elsewhere is taken
      await pull(m, true);
      await push(m);
    } catch (e) {
      console.warn('[sync]', e);
      setStatus('offline'); // carry on with what is here; it is saved when the connection returns
    }
    return { kind: 'ready' };
  }
  const rows = await fetchRows();
  if (m) clearLocal(); // someone else's data was left here
  else if (localStorage.getItem(GUEST) === null) {
    localStorage.setItem(GUEST, JSON.stringify(Object.fromEntries(allKeys().map((k) => [k, localStorage.getItem(k)!]))));
    clearLocal();
  }
  const next: Meta = { userId: user, items: {} };
  for (const r of rows) if (synced(r.key)) adopt(next, r);
  writeMeta(next);
  const g = guestData();
  return { kind: !rows.length && !m && (g[ACCOUNT] || g.watchlist || g.customIndicators) ? 'offer' : 'ready' };
};

/** The answer to the offer: copy what this browser held into the new account */
export const importGuest = () => {
  for (const [k, v] of Object.entries(guestData())) if (synced(k)) localStorage.setItem(k, v);
};

/** True when everything is saved */
export const flush = async (): Promise<boolean> => {
  const m = readMeta();
  if (!m) return true;
  try {
    await push(m);
    return dirtyKeys(m).length === 0;
  } catch {
    return false;
  }
};

/** After signing out: nothing of this user stays in the browser, and what was here before comes back */
export const leave = () => {
  stopped = true;
  clearLocal();
  for (const [k, v] of Object.entries(guestData())) localStorage.setItem(k, v);
  localStorage.removeItem(GUEST);
  localStorage.removeItem(META);
};
