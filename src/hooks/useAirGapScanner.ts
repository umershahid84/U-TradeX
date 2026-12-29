import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RealMarketDataService } from '../services/realMarketData';
import { AirGapSetup, CurlSetup, dailyRange, findAirGap, findCurl } from '../utils/airGap';
import { MoomooLists, NASDAQ_100, RUSSELL_3000, SP_500, UniverseId, loadRussell, saveRussell, universeSymbols } from '../utils/universes';
import { enableSound, playAlert } from '../utils/alertSound';
import { etClock } from '../utils/lateDay';
import { closeMinutes, isTradingDay } from '../utils/marketCalendar';
import { ScanTf, alertWindow, scanTf, toScanBars } from '../utils/airGapTimeframes';

export interface GapAlert {
  id: string;
  type: 'entry' | 'target';
  symbol: string;
  side: 'long' | 'short';
  price: number;
  entry: number;
  target: number;
  targetLabel: string;
  roomAtr: number;
  time: number;
  /** Candle size of the scan that raised it (missing on alerts from before this was stored) */
  tf?: ScanTf;
}

export interface GapSettings {
  universe: UniverseId;
  interval: ScanTf;
  /** Fewest ATRs of empty space for an entry to count (and alert) */
  minRoomAtr: number;
  sound: boolean;
  /** A soft beep when a symbol newly shows a possible 5/12 curl */
  curlSound: boolean;
  /** Raise alerts only from 9:25 ET to the close on weekdays, so overnight and pre-market noise does not alert */
  alertsFrom925: boolean;
  running: boolean;
}

const DEFAULTS: GapSettings = { universe: 'ndx', interval: '5m', minRoomAtr: 1.5, sound: true, curlSound: false, alertsFrom925: true, running: false };
const KEY = 'airGapSettings';
// a browser keeps 6 connections to one address: two stay free for the chart and prices
const CONCURRENCY = 4;
const REFRESH_MS = 30_000;
const FULL_EVERY_MS = 10 * 60_000;

/** This many symbols failing in a row means the data source is away, not that the symbols are bad */
const FAILS_IN_A_ROW = 18;

// The page can reload under a running scan (settings from another device, the data bridge coming back, a refresh, a tab the browser put to
// sleep). This tab then remembers that it was scanning and what it had found, and carries on. A newly opened tab still starts stopped.
const RUN_KEY = 'airGapRunning';
const KEPT_KEY = 'airGapKept';
interface Kept {
  at: number;
  universe: UniverseId;
  interval: ScanTf;
  lastFull: number;
  setups: Record<string, AirGapSetup>;
  curls: Record<string, CurlSetup>;
  changes: Record<string, number>;
}
const wasRunning = () => {
  try {
    return sessionStorage.getItem(RUN_KEY) === '1';
  } catch {
    return false;
  }
};
const loadKept = (): Kept | null => {
  try {
    const k = JSON.parse(sessionStorage.getItem(KEPT_KEY) ?? 'null') as Kept | null;
    sessionStorage.removeItem(KEPT_KEY);
    return k && wasRunning() && Date.now() - k.at < FULL_EVERY_MS ? k : null;
  } catch {
    return null;
  }
};

const loadSettings = (): GapSettings => {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}'), running: wasRunning() };
  } catch {
    return DEFAULTS;
  }
};

const todayKey = () => `airGapAlerts:${etClock(Date.now()).date}`;
/** Alerts already raised in the last days: a daily or 4-hour break must not alert again every morning */
const loadSeen = (): string[] => {
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) {
    try {
      const v = JSON.parse(localStorage.getItem(`airGapAlerts:${etClock(Date.now() - i * 86_400_000).date}`) ?? '[]');
      if (Array.isArray(v)) ids.push(...v.map((a: GapAlert) => a.id));
    } catch {
      /* unreadable day */
    }
  }
  return ids;
};
const loadBoard = (): GapAlert[] => {
  try {
    const v = JSON.parse(localStorage.getItem(todayKey()) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Options {
  watchlist: string[];
  /** Called for every new alert (the app shows a toast) */
  onAlert: (a: GapAlert) => void;
}

/**
 * Scans a list of symbols for air gaps between EMA clouds. It runs while "running" is on, whichever tab is open: one full
 * pass over the list, then a refresh of the best candidates every 30 seconds and a full pass every 10 minutes. New entries
 * (and later target hits) become alerts with an optional sound, kept in a board for the day.
 */
export function useAirGapScanner({ watchlist, onAlert }: Options) {
  const [settings, setSettings] = useState<GapSettings>(loadSettings);
  const [setups, setSetups] = useState<Record<string, AirGapSetup>>({});
  const [progress, setProgress] = useState({ done: 0, total: 0, failed: 0, minsLeft: 0 });
  const [updatedAt, setUpdatedAt] = useState(0);
  // how many of the scanned symbols are up / down on the day (the dashboard's breadth line)
  const [breadth, setBreadth] = useState({ up: 0, down: 0, total: 0 });
  const changes = useRef<Record<string, number>>({});
  // symbols whose 5 and 12 EMA are about to cross
  const [curls, setCurls] = useState<CurlSetup[]>([]);
  const curlMap = useRef<Record<string, CurlSetup>>({});
  const curlSeen = useRef(new Set<string>());
  const [board, setBoard] = useState<GapAlert[]>(loadBoard);
  const [russell, setRussellState] = useState<string[]>(loadRussell);
  // index lists as Moomoo classifies them (when the app runs locally with Moomoo); the built-in ones are the fallback
  const [listInfo, setListInfo] = useState<Record<string, { source: 'moomoo' | 'fallback'; count: number; note?: string }>>({});
  const moomooLists = useRef<MoomooLists>({});
  const russellRef = useRef(russell);
  russellRef.current = russell;
  const setRussell = useCallback((symbols: string[]) => {
    saveRussell(symbols);
    setRussellState(symbols);
  }, []);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onAlertRef = useRef(onAlert);
  onAlertRef.current = onAlert;
  const watchRef = useRef(watchlist);
  watchRef.current = watchlist;
  const daily = useRef(new Map<string, { day: string; value: number | null; at: number }>());
  const seen = useRef(new Set<string>(loadSeen()));
  const live = useRef<Record<string, AirGapSetup>>({});
  const kept = useRef<Kept | null>(null);
  const lastFullRef = useRef(0);
  // the data source stopped answering: the scan is still on and tries again
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    kept.current = loadKept() ?? kept.current;
    const keep = () => {
      const { running, universe, interval } = settingsRef.current;
      if (!running) return;
      try {
        const k: Kept = { at: Date.now(), universe, interval, lastFull: lastFullRef.current, setups: live.current, curls: curlMap.current, changes: changes.current };
        sessionStorage.setItem(KEPT_KEY, JSON.stringify(k));
      } catch {
        /* no room: the scan starts over */
      }
    };
    window.addEventListener('pagehide', keep);
    return () => window.removeEventListener('pagehide', keep);
  }, []);

  const update = useCallback((patch: Partial<GapSettings>) => {
    setSettings((s) => {
      const next = { ...s, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify({ ...next, running: false }));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
    if (patch.running !== undefined) {
      try {
        if (patch.running) sessionStorage.setItem(RUN_KEY, '1');
        else sessionStorage.removeItem(RUN_KEY);
      } catch {
        /* storage unavailable */
      }
    }
    if (patch.sound) enableSound();
  }, []);

  const raise = useCallback((a: Omit<GapAlert, 'id' | 'tf'>, breakTime: number | null) => {
    const tf = settingsRef.current.interval;
    const id = `${a.type}|${a.symbol}|${a.side}|${breakTime ?? 'x'}|${tf}`;
    if (seen.current.has(id)) return;
    seen.current.add(id);
    const alert: GapAlert = { ...a, id, tf };
    setBoard((b) => {
      const next = [alert, ...b].slice(0, 300);
      try {
        localStorage.setItem(todayKey(), JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
    if (settingsRef.current.sound) playAlert(a.type);
    onAlertRef.current(alert);
  }, []);

  // one symbol: candles and the day's usual range, then its air gap
  const scanSymbol = useCallback(async (symbol: string, hot: boolean): Promise<AirGapSetup | null> => {
    const market = RealMarketDataService.getInstance();
    const { interval } = settingsRef.current;
    // a full pass (hundreds of symbols) goes to Schwab when connected; the best candidates are re-read more often
    const spec = scanTf(interval);
    const { bars: raw, source } = await market.fetchChartWithSource(symbol, spec.fetch, spec.range, false, hot ? 'scan' : 'yahoo');
    const bars = toScanBars(interval, raw);
    const day = etClock(Date.now()).date;
    let d = daily.current.get(symbol);
    // the day's change, for the breadth line: last price against the previous session's close
    if (bars.length > 1) {
      const lastDay = etClock(bars[bars.length - 1].time).date;
      let k = bars.length - 1;
      while (k >= 0 && etClock(bars[k].time).date === lastDay) k--;
      if (k >= 0 && bars[k].close > 0) changes.current[symbol] = (bars[bars.length - 1].close / bars[k].close - 1) * 100;
    }
    // a possible 5/12 curl, for every symbol (cheap): a new one beeps when curl sound is on and the data is live
    const curl = findCurl(symbol, bars, source);
    if (curl) {
      curlMap.current[symbol] = curl;
      const key = `${symbol}|${curl.side}`;
      if (!curlSeen.current.has(key)) {
        curlSeen.current.add(key);
        if (settingsRef.current.curlSound && Date.now() - curl.asOf < spec.ms + 8 * 300_000) playAlert('curl');
      }
    } else {
      delete curlMap.current[symbol];
      curlSeen.current.delete(`${symbol}|up`);
      curlSeen.current.delete(`${symbol}|down`);
    }
    // a range that could not be loaded is asked for again after a few minutes, not only tomorrow
    if (d && d.value === null && Date.now() - d.at > 3 * 60_000) d = undefined;
    // most symbols have no air gap at all: the day's usual range is only fetched for the ones that do
    if ((!d || d.day !== day) && !findAirGap(symbol, bars, null, {}, source)) return null;
    if (!d || d.day !== day) {
      let value: number | null = null;
      try {
        value = dailyRange(await market.fetchChartData(symbol, '1d', '3mo', false, true));
      } catch {
        /* the gap still works without it */
      }
      d = { day, value, at: Date.now() };
      daily.current.set(symbol, d);
    }
    return findAirGap(symbol, bars, d.value, {}, source);
  }, []);

  const handle = useCallback(
    (s: AirGapSetup, barMs: number) => {
      const min = settingsRef.current.minRoomAtr;
      if (settingsRef.current.alertsFrom925) {
        const c = etClock(Date.now());
        if (!isTradingDay(c.date) || c.minutes < 9 * 60 + 25 || c.minutes > closeMinutes(c.date)) return;
      }
      // only live data raises alerts: a closed market must not replay the last session's entries
      const fresh = Date.now() - (s.breakTime ?? 0) < alertWindow(barMs);
      // a break counts once its candle has closed: a candle still forming can slip back into the cloud
      if (s.breakTime !== null && s.breakTime + barMs > Date.now()) return;
      if (s.state === 'entry' && s.roomAtr >= min && fresh) {
        raise({ type: 'entry', symbol: s.symbol, side: s.side, price: s.price, entry: s.entry, target: s.target, targetLabel: s.targetLabel, roomAtr: s.roomAtr, time: Date.now() }, s.breakTime);
      } else if (s.state === 'target' && fresh && seen.current.has(`entry|${s.symbol}|${s.side}|${s.breakTime ?? 'x'}|${settingsRef.current.interval}`)) {
        raise({ type: 'target', symbol: s.symbol, side: s.side, price: s.price, entry: s.entry, target: s.target, targetLabel: s.targetLabel, roomAtr: s.roomAtr, time: Date.now() }, s.breakTime);
      }
    },
    [raise]
  );

  const symbolsOf = useCallback(() => universeSymbols(settingsRef.current.universe, watchRef.current, russellRef.current, moomooLists.current), []);

  /** Ask Moomoo for the lists the chosen universe needs (once per session each); the built-in ones are used when it has none */
  const loadLists = useCallback(async () => {
    const u = settingsRef.current.universe;
    const need: ('ndx' | 'sp500' | 'russell3000')[] = u === 'ndx' ? ['ndx'] : u === 'sp500' ? ['sp500'] : u === 'both' ? ['ndx', 'sp500'] : u === 'russell' ? ['russell3000'] : [];
    for (const name of need) {
      if (moomooLists.current[name]) continue;
      try {
        const r = await RealMarketDataService.getInstance().getUniverse(name);
        moomooLists.current[name] = r.symbols;
        setListInfo((i) => ({ ...i, [name]: { source: 'moomoo', count: r.symbols.length, note: r.plate } }));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const fallback = (name === 'russell3000' ? RUSSELL_3000 : name === 'ndx' ? NASDAQ_100 : SP_500).length;
        setListInfo((i) => ({ ...i, [name]: { source: 'fallback', count: fallback, note: /Unknown endpoint|unreachable|not running/i.test(msg) ? 'Moomoo is not connected here' : msg } }));
      }
    }
  }, []);

  // the scan loop
  useEffect(() => {
    if (!settings.running) return;
    let cancelled = false;
    const barMs = scanTf(settings.interval).ms;

    /** False when the data source did not answer, so the pass was given up */
    const pass = async (symbols: string[], full: boolean): Promise<boolean> => {
      let done = 0, failed = 0, inARow = 0;
      const queue = [...symbols];
      const again: string[] = [];
      const startedAt = Date.now();
      let lastHot = startedAt;
      if (full) setProgress({ done: 0, total: symbols.length, failed: 0, minsLeft: 0 });
      let lastFlush = 0;
      const flush = (force = false) => {
        if (!force && Date.now() - lastFlush < 700) return;
        lastFlush = Date.now();
        setSetups({ ...live.current });
        setCurls(Object.values(curlMap.current).sort((a, b) => a.gapAtr - b.gapAtr));
        setUpdatedAt(Date.now());
        const vals = Object.values(changes.current);
        setBreadth({ up: vals.filter((v) => v > 0).length, down: vals.filter((v) => v < 0).length, total: vals.length });
        // the pace is only known after a while
        const minsLeft = done >= 40 ? Math.ceil((((Date.now() - startedAt) / done) * (symbols.length - done)) / 60_000) : 0;
        if (full) setProgress({ done, total: symbols.length, failed, minsLeft });
      };
      const worker = async () => {
        while (!cancelled && inARow < FAILS_IN_A_ROW) {
          // a long list takes many minutes: re-read the best candidates in between, so their entries are not missed
          if (full && Date.now() - lastHot > 120_000) {
            lastHot = Date.now();
            const best = Object.values(live.current).sort((a, b) => b.score - a.score).slice(0, 20).map((s) => s.symbol);
            again.push(...best.filter((s) => !again.includes(s)));
          }
          const repeat = again.shift();
          const sym = repeat ?? queue.shift();
          if (!sym) return;
          try {
            const s = await scanSymbol(sym, !full || !!repeat);
            if (cancelled) return;
            inARow = 0;
            setStalled(false);
            if (s) {
              live.current[sym] = s;
              handle(s, barMs);
            } else delete live.current[sym];
          } catch {
            inARow++;
            if (!repeat) failed++;
          }
          if (!repeat) done++;
          flush();
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      if (cancelled) return true;
      flush(true);
      const ok = inARow < FAILS_IN_A_ROW && (done === 0 || failed < done);
      setStalled(!ok);
      return ok;
    };

    (async () => {
      await loadLists();
      if (cancelled) return;
      const k = kept.current;
      kept.current = null;
      const carryOn = k && k.universe === settings.universe && k.interval === settings.interval ? k : null;
      live.current = carryOn?.setups ?? {};
      changes.current = carryOn?.changes ?? {};
      curlMap.current = carryOn?.curls ?? {};
      curlSeen.current = new Set(Object.values(curlMap.current).map((c) => `${c.symbol}|${c.side}`));
      setSetups({ ...live.current });
      setCurls(Object.values(curlMap.current).sort((x, y) => x.gapAtr - y.gapAtr));
      setStalled(false);
      if (carryOn) setUpdatedAt(carryOn.at);
      // 0 = a full pass is due; only a full pass that finished counts
      lastFullRef.current = carryOn?.lastFull ?? 0;
      let fullEvery = FULL_EVERY_MS;
      while (!cancelled) {
        const now = Date.now();
        try {
          if (now - lastFullRef.current >= fullEvery) {
            // a pass the data source did not answer is tried again after the usual short wait
            if ((await pass(symbolsOf(), true)) && !cancelled) {
              lastFullRef.current = now;
              // a long list (the Russell 3000) takes minutes: leave at least as long again before the next full pass
              fullEvery = Math.max(FULL_EVERY_MS, (Date.now() - now) * 1.5);
            }
          } else {
            // the best candidates and anything already in play
            const hot = [
              ...new Set([
                ...Object.values(live.current).sort((x, y) => y.score - x.score).slice(0, 40).map((x) => x.symbol),
                ...Object.values(curlMap.current).slice(0, 20).map((c) => c.symbol),
              ]),
            ];
            await pass(hot, false);
          }
        } catch (e) {
          // one bad round must not end the scan
          console.warn('[air gap scan]', e);
        }
        await sleep(REFRESH_MS);
      }
    })();
    return () => {
      cancelled = true;
    };
    // a change of list or candle size starts a fresh scan
  }, [settings.running, settings.universe, settings.interval, russell.length, scanSymbol, handle, symbolsOf, loadLists]);

  const clearBoard = useCallback(() => {
    setBoard([]);
    seen.current.clear();
    try {
      localStorage.removeItem(todayKey());
    } catch {
      /* storage unavailable */
    }
  }, []);

  // best first: only setups that still have room and have not reached their target
  // the market agrees with a setup when most scanned stocks are moving its way (longs: 55% or more up, shorts: 55% or more down)
  const marketBias: 'bull' | 'bear' | 'mixed' = breadth.total < 30 ? 'mixed' : breadth.up / breadth.total >= 0.55 ? 'bull' : breadth.down / breadth.total >= 0.55 ? 'bear' : 'mixed';
  const marketFactor = (side: 'long' | 'short') => (marketBias === 'mixed' ? 1 : (marketBias === 'bull') === (side === 'long') ? 1.1 : 0.85);
  const ranked = useMemo(
    () =>
      Object.values(setups)
        .filter((s) => s.state !== 'target' && s.roomAtr >= settings.minRoomAtr)
        .map((s) => ({ ...s, score: s.score * marketFactor(s.side) }))
        .sort((a, b) => b.score - a.score),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setups, settings.minRoomAtr, marketBias]
  );

  return { settings, update, setups, ranked, marketBias, progress, stalled, updatedAt, board, clearBoard, russell, setRussell, listInfo, breadth, curls };
}
