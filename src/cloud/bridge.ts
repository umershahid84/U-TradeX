// Where market data requests go. The local app has its own server under /api. The hosted site has none for prices: each user runs the
// data bridge on their own computer (local/bridge.ts), which uses their own Schwab app or Moomoo.
import { cloudOn } from './config';

export const bridgeMode = cloudOn && (import.meta.env.PROD || import.meta.env.VITE_BRIDGE === '1');
export const BRIDGE = 'http://127.0.0.1:8181';

export type BridgeState = 'checking' | 'none' | 'unpaired' | 'ready';
let state: BridgeState = bridgeMode ? 'checking' : 'ready';
let version = '';
let token = '';
let slot = '';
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
  // nothing to look for until this browser has been paired (looking makes the browser ask for permission)
  if (bridgeMode && !token) set('none');
};
export const bridgePaired = () => !!token;
const setToken = (t: string) => {
  token = t;
  if (t) localStorage.setItem(slot, t);
  else localStorage.removeItem(slot);
};

const auth = () => ({ Authorization: `Bearer ${token}` });
const NOT_READY = 'Your data bridge is not connected (Connect data, top right)';

/** The address and headers for one /api path. Fear & Greed is public and comes from the site itself. */
export const apiTarget = (path: string): { url: string; headers?: Record<string, string>; token?: string } => {
  if (!bridgeMode || path === 'feargreed') return { url: `/api/${path}` };
  if (!token || state === 'none') throw new Error(NOT_READY);
  return { url: `${BRIDGE}/api/${path}`, headers: auth(), token };
};

export const apiFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
  const { url, headers } = apiTarget(path);
  return fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...headers } });
};

const post = async (path: string, body: object): Promise<any> => {
  let r: Response;
  try {
    r = await fetch(`${BRIDGE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? auth() : {}) }, body: JSON.stringify(body) });
  } catch {
    throw new Error('The data bridge does not answer. Is its window open?');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The bridge answered ${r.status}`);
  return j;
};

export const checkBridge = async (): Promise<BridgeState> => {
  if (!bridgeMode) return state;
  try {
    const r = await fetch(`${BRIDGE}/health`, { headers: token ? auth() : {}, signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    version = j.version ?? '';
    set(j.app !== 'u-tradex-bridge' ? 'none' : j.paired ? 'ready' : 'unpaired');
  } catch {
    set('none');
  }
  return state;
};

export const pairBridge = async (code: string) => {
  setToken('');
  setToken((await post('/pair', { code })).token);
  await checkBridge();
};
export const unpairBridge = async () => {
  await post('/unpair', {}).catch(() => undefined);
  setToken('');
  set('unpaired');
};
export const bridgeSettings = (patch: { alphaKey?: string } = {}): Promise<{ alphaKey: boolean }> => post('/settings', patch);
