// Where market data requests go. The local app has its own server under /api. The hosted site has none for prices: each user runs the
// data bridge on their own computer (local/bridge.ts), which uses their own Schwab app or Moomoo. A phone reaches that computer through
// the user's private Tailscale network, at the address the bridge shows under "Use it on your phone".
import { cloudOn } from './config';

export const bridgeMode = cloudOn && (import.meta.env.PROD || import.meta.env.VITE_BRIDGE === '1');
const HERE = 'http://127.0.0.1:8181';

/** "https://PC.tail1.ts.net:8181/" → "pc.tail1.ts.net:8181"; null when it is not a Tailscale address */
export const cleanAddress = (s: string): string | null => {
  const t = s.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/.*$/, '');
  const m = /^((?:[a-z0-9-]+\.)+ts\.net)(?::(\d{1,5}))?$/.exec(t);
  return m ? `${m[1]}:${m[2] ?? 8181}` : null;
};

const OFFER = 'bridge:offer';
export interface PhoneLink { address: string; code: string }
/** What the QR code on the computer holds. It is only filled in: nothing connects until the user presses Connect. */
export const phoneLink = (l: PhoneLink) => `${window.location.origin}/#phone=${encodeURIComponent(l.address)}&code=${encodeURIComponent(l.code)}`;
if (bridgeMode && typeof window !== 'undefined' && window.location.hash.startsWith('#phone=')) {
  const q = new URLSearchParams(window.location.hash.slice(1));
  const address = cleanAddress(q.get('phone') ?? '');
  // kept through signing in
  if (address) sessionStorage.setItem(OFFER, JSON.stringify({ address, code: (q.get('code') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 12) }));
  window.history.replaceState(null, '', window.location.pathname);
}
export const phoneOffer = (): PhoneLink | null => {
  try { return JSON.parse(sessionStorage.getItem(OFFER) ?? 'null'); } catch { return null; }
};
export const dropOffer = () => sessionStorage.removeItem(OFFER);

export type BridgeState = 'checking' | 'none' | 'unpaired' | 'ready';
let state: BridgeState = bridgeMode ? 'checking' : 'ready';
let version = '';
let token = '';
let slot = '';
/** The other computer's address, when the bridge does not run on this one */
let address = '';
const listeners = new Set<() => void>();
const set = (s: BridgeState) => {
  if (s === state) return;
  state = s;
  listeners.forEach((f) => f());
};
export const bridgeState = () => state;
export const bridgeVersion = () => version;
export const onBridge = (f: () => void) => {
  listeners.add(f);
  return () => { listeners.delete(f); };
};

/** Each user of this browser pairs for themselves: one person's Schwab data never shows up under another's login */
export const setBridgeUser = (userId: string) => {
  slot = `bridge:${userId}`;
  token = localStorage.getItem(slot) ?? '';
  address = localStorage.getItem(`${slot}:at`) ?? '';
  // nothing to look for until this browser has been paired (looking makes the browser ask for permission)
  if (bridgeMode && !token) set('none');
};
export const bridgePaired = () => !!token;
export const bridgeAddress = () => address;
const base = () => (address ? `https://${address}` : HERE);
const keep = (key: string, value: string) => (value ? localStorage.setItem(key, value) : localStorage.removeItem(key));
const setToken = (t: string, at = address) => {
  token = t;
  address = at;
  keep(slot, t);
  keep(`${slot}:at`, at);
};

const auth = () => ({ Authorization: `Bearer ${token}` });
const NOT_READY = 'Your data bridge is not connected (Connect data, top right)';

/** The address and headers for one /api path. Fear & Greed is public and comes from the site itself. */
export const apiTarget = (path: string): { url: string; headers?: Record<string, string>; token?: string } => {
  if (!bridgeMode || path === 'feargreed') return { url: `/api/${path}` };
  if (!token || state === 'none') throw new Error(NOT_READY);
  return { url: `${base()}/api/${path}`, headers: auth(), token };
};

export const apiFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
  const { url, headers } = apiTarget(path);
  return fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...headers } });
};

const post = async (path: string, body: object): Promise<any> => {
  let r: Response;
  try {
    r = await fetch(`${base()}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? auth() : {}) }, body: JSON.stringify(body) });
  } catch {
    throw new Error(address ? 'Your computer does not answer. Check that it is on and awake with the data bridge running, and that Tailscale is connected on both devices.' : 'The data bridge does not answer. Is its window open?');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The bridge answered ${r.status}`);
  return j;
};

/** Sent on `window` when prices are available again after the bridge was away */
export const DATA_BACK = 'u-tradex:data-back';
// a busy moment (a scan fills the browser's few connections to the bridge) is not an absence: only this many misses in a row are
const MISSES = 3;
let misses = 0;

export const checkBridge = async (): Promise<BridgeState> => {
  if (!bridgeMode) return state;
  try {
    const r = await fetch(`${base()}/health`, { headers: token ? auth() : {}, priority: 'high', signal: AbortSignal.timeout(address ? 15_000 : 8000) });
    const j = await r.json();
    if (version !== (version = j.version ?? '')) listeners.forEach((f) => f());
    misses = 0;
    set(j.app !== 'u-tradex-bridge' ? 'none' : j.paired ? 'ready' : 'unpaired');
  } catch {
    if (state !== 'ready' || ++misses >= MISSES) set('none');
  }
  return state;
};

/** `at`: the address of the other computer; empty for a bridge on this one */
export const pairBridge = async (code: string, at = '') => {
  const old = { token, address };
  token = '';
  address = at;
  try {
    setToken((await post('/pair', { code })).token, at);
  } catch (e) {
    ({ token, address } = old);
    throw e;
  }
  await checkBridge();
};
export const unpairBridge = async () => {
  await post('/unpair', {}).catch(() => undefined);
  const away = !!address;
  setToken('', '');
  set(away ? 'none' : 'unpaired');
};
export const bridgeSettings = (patch: { alphaKey?: string } = {}): Promise<{ alphaKey: boolean }> => post('/settings', patch);

export interface PhoneAccess { on: boolean; address?: string; code?: string; /** Tailscale wants the user to allow it on this page first */ approve?: string }
/** On the computer: phone access through Tailscale. Without `on` it only looks. */
export const phoneAccess = async (on?: boolean): Promise<PhoneAccess> => (on === undefined ? (await apiGet('/phone')) : post('/phone', { on }));
const apiGet = async (path: string) => {
  const r = await fetch(`${base()}${path}`, { headers: auth() });
  if (!r.ok) throw new Error(`The bridge answered ${r.status}`);
  return r.json();
};
