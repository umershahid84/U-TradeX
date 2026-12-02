import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { OptionContract, ChartData } from '../types';
import { OptionsDirectionGuide } from './OptionsDirectionGuide';
import { OptionPnlEstimate } from './OptionPnlEstimate';
import { solveIv, yearsToExpiry } from '../utils/optionPricing';
import { RealMarketDataService, OptionChainData } from '../services/realMarketData';
import { OptionSide, RatedOption, daysToExpiry, rankOtmOptions, rankZeroDte } from '../utils/optionScoring';
import { etClock } from '../utils/lateDay';
import { PickLogView } from './PickLogView';
import { HORIZONS, HorizonId, horizonExpiries, rankHorizon } from '../utils/optionHorizons';
import { PickEntry, loadPicks } from '../utils/pickLog';
import './OptionsPanel.css';

interface OptionsPanelProps {
  symbol: string;
  currentPrice: number;
  balance: number;
  chartData: ChartData[];
  chartLabel: string;
  onBuyOption: (option: Omit<OptionContract, 'quantity'> & { quantity: number }) => void;
}

interface ExpiryChain {
  expiry: string;
  calls: OptionChainData[];
  puts: OptionChainData[];
}

interface Selection {
  expiry: string;
  option: OptionChainData;
}

// Expiries scanned for the best contracts: far enough out to have time, not so far they are illiquid
const SCAN_MIN_DTE = 5;
const SCAN_MAX_DTE = 75;
const SCAN_MAX_EXPIRIES = 5;
const REFRESH_MS = 60_000;

const fmtExpiry = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

// Estimated fill: the bid/ask midpoint, falling back to the last trade when there is no quote
const fillPrice = (o: OptionChainData): number => (o.bid > 0 && o.ask > 0 ? (o.bid + o.ask) / 2 : o.lastPrice);

export const OptionsPanel: React.FC<OptionsPanelProps> = ({
  symbol,
  currentPrice,
  balance,
  chartData,
  chartLabel,
  onBuyOption,
}) => {
  const [optionType, setOptionType] = useState<OptionSide>('call');
  const [view, setView] = useState<'best' | 'zero' | 'horizon' | 'chain' | 'log'>('best');
  const [horizonId, setHorizonId] = useState<HorizonId>('swing');
  const [picks, setPicks] = useState<PickEntry[]>(loadPicks);
  useEffect(() => {
    if (view !== 'log') return;
    setPicks(loadPicks());
    const id = setInterval(() => setPicks(loadPicks()), 15_000);
    return () => clearInterval(id);
  }, [view]);
  const [expiryDates, setExpiryDates] = useState<string[]>([]);
  const [chains, setChains] = useState<Record<string, ExpiryChain>>({});
  const [chainExpiry, setChainExpiry] = useState('');
  const [selected, setSelected] = useState<Selection | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // where the prices come from, and when the contracts on screen were last refreshed
  const [source, setSource] = useState<'moomoo' | 'yahoo' | ''>('');
  const [updatedAt, setUpdatedAt] = useState(0);

  const marketData = RealMarketDataService.getInstance();
  // reasons chain requests failed, to show instead of a generic message
  const loadErrors = useRef<string[]>([]);

  const loadChain = useCallback(
    async (expiry: string): Promise<ExpiryChain | null> => {
      const result = await marketData.fetchOptionsChain(symbol, expiry).catch((e: unknown) => {
        loadErrors.current.push(e instanceof Error ? e.message : String(e));
        return [];
      });
      if (!result.length) return null;
      setSource(marketData.lastOptionsSource);
      setUpdatedAt(Date.now());
      return { expiry, calls: result[0].calls || [], puts: result[0].puts || [] };
    },
    [symbol]
  );

  // Load expirations, then the chains for the expiries worth scanning
  useEffect(() => {
    let cancelled = false;
    setSelected(null);
    setChains({});
    setExpiryDates([]);
    setError('');

    const run = async (initial: boolean) => {
      if (initial) setLoading(true);
      loadErrors.current = [];
      try {
        let dates: string[];
        try {
          dates = await marketData.getOptionExpirations(symbol);
        } catch (e) {
          if (!cancelled) setError(`Could not load options for ${symbol}: ${e instanceof Error ? e.message : String(e)}`);
          return;
        }
        if (cancelled) return;
        if (!dates.length) {
          setError(`No options are listed for ${symbol}`);
          return;
        }
        setExpiryDates(dates);
        setChainExpiry((prev) => (prev && dates.includes(prev) ? prev : dates[0]));

        let scan = dates.filter((d) => {
          const dte = daysToExpiry(d);
          return dte >= SCAN_MIN_DTE && dte <= SCAN_MAX_DTE;
        });
        if (!scan.length) scan = dates.slice(0, 3);
        scan = scan.slice(0, SCAN_MAX_EXPIRIES);

        const loaded = await Promise.all(scan.map(loadChain));
        if (cancelled) return;
        const next: Record<string, ExpiryChain> = {};
        loaded.forEach((c) => { if (c) next[c.expiry] = c; });
        if (!Object.keys(next).length) setError(`Could not load the options chain${loadErrors.current[0] ? `: ${loadErrors.current[0]}` : '. Try again shortly.'}`);
        else setError('');
        setChains((prev) => ({ ...prev, ...next }));
      } finally {
        if (!cancelled && initial) setLoading(false);
      }
    };

    void run(true);
    const id = setInterval(() => void run(false), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbol, loadChain]);

  // Full-chain view can show any expiry, so fetch ones that were not scanned
  useEffect(() => {
    if (view !== 'chain' || !chainExpiry || chains[chainExpiry]) return;
    let cancelled = false;
    setLoading(true);
    loadChain(chainExpiry)
      .then((c) => { if (!cancelled && c) setChains((prev) => ({ ...prev, [c.expiry]: c })); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [view, chainExpiry, chains, loadChain]);

  const ranked = useMemo(
    () => (currentPrice > 0 ? rankOtmOptions(optionType, Object.values(chains), currentPrice) : []),
    [chains, optionType, currentPrice]
  );

  // 0DTE: the contracts that expire today (New York date). Only listed for names with daily expiries (SPY, QQQ, ...).
  const todayEt = etClock(Date.now());
  const zeroExpiry = expiryDates.includes(todayEt.date) ? todayEt.date : '';
  const marketClosed = todayEt.weekday === 0 || todayEt.weekday === 6 || todayEt.minutes >= 16 * 60;
  const zeroChain = zeroExpiry ? chains[zeroExpiry] : undefined;
  const zeroBest = useMemo(
    () => ({
      call: zeroChain && currentPrice > 0 ? rankZeroDte('call', zeroChain, currentPrice) : [],
      put: zeroChain && currentPrice > 0 ? rankZeroDte('put', zeroChain, currentPrice) : [],
    }),
    [zeroChain, currentPrice]
  );

  // today's chain is not in the usual scan (that starts 5 days out): load it here and keep it fresh
  useEffect(() => {
    if (view !== 'zero' || !zeroExpiry) return;
    let cancelled = false;
    const load = () =>
      loadChain(zeroExpiry).then((c) => {
        if (!cancelled && c) setChains((prev) => ({ ...prev, [c.expiry]: c }));
      });
    void load();
    const id = setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [view, zeroExpiry, loadChain]);

  const chainRows = useMemo(() => {
    const chain = chains[chainExpiry];
    if (!chain || currentPrice <= 0) return [];
    const list = optionType === 'call' ? chain.calls : chain.puts;
    return [...list]
      .sort((a, b) => Math.abs(a.strike - currentPrice) - Math.abs(b.strike - currentPrice))
      .slice(0, 12)
      .sort((a, b) => a.strike - b.strike);
  }, [chains, chainExpiry, optionType, currentPrice]);

  // Horizon picker: load the few expiries inside the chosen holding period (longer ones are outside the usual scan)
  const horizon = HORIZONS.find((h) => h.id === horizonId)!;
  useEffect(() => {
    if (view !== 'horizon' || !expiryDates.length) return;
    let cancelled = false;
    const load = () =>
      Promise.all(horizonExpiries(horizon, expiryDates).map(loadChain)).then((list) => {
        if (cancelled) return;
        const next: Record<string, ExpiryChain> = {};
        list.forEach((c) => { if (c) next[c.expiry] = c; });
        if (Object.keys(next).length) setChains((prev) => ({ ...prev, ...next }));
      });
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [view, horizon, expiryDates, loadChain]);
  const horizonPicks = useMemo(
    () => (currentPrice > 0 ? rankHorizon(horizon, optionType, horizonExpiries(horizon, expiryDates).map((d) => chains[d]).filter(Boolean), currentPrice) : []),
    [horizon, optionType, expiryDates, chains, currentPrice]
  );

  // With a live feed, refresh the contracts on screen every few seconds (the full scan above runs once a minute)
  const liveKeys = useMemo(() => {
    const keys: string[] = [];
    if (view === 'best') ranked.slice(0, 8).forEach((r) => keys.push(`${symbol}|${r.expiry}|${r.contract.strike}|${optionType}`));
    else if (view === 'horizon') horizonPicks.forEach((r) => keys.push(`${symbol}|${r.expiry}|${r.contract.strike}|${optionType}`));
    else if (view === 'zero') [...zeroBest.call, ...zeroBest.put].forEach((r) => keys.push(`${symbol}|${r.expiry}|${r.contract.strike}|${r.side}`));
    else chainRows.forEach((c) => keys.push(`${symbol}|${chainExpiry}|${c.strike}|${optionType}`));
    if (selected) keys.push(`${symbol}|${selected.expiry}|${selected.option.strike}|${optionType}`);
    return [...new Set(keys)].join(',');
  }, [view, ranked, horizonPicks, zeroBest, chainRows, chainExpiry, selected, symbol, optionType]);

  // newest quotes (from the 3-second refresh or the live stream) written into the chains and the selected contract
  type LiveQuote = { key: string; bid: number; ask: number; last: number; iv?: number };
  const ctxRef = useRef({ optionType });
  ctxRef.current = { optionType };
  const applyQuotes = useCallback((quotes: LiveQuote[]) => {
    if (!quotes.length) return;
    const patch = (c: OptionChainData, q: LiveQuote): OptionChainData => ({
      ...c, bid: q.bid, ask: q.ask, lastPrice: q.last, impliedVolatility: q.iv || c.impliedVolatility,
    });
    setChains((prev) => {
      const next = { ...prev };
      for (const q of quotes) {
        const [, expiry, strike, type] = q.key.split('|');
        const chain = next[expiry];
        if (!chain) continue;
        const side = type === 'put' ? 'puts' : 'calls';
        next[expiry] = { ...chain, [side]: chain[side].map((c) => (Math.abs(c.strike - Number(strike)) < 0.0005 ? patch(c, q) : c)) };
      }
      return next;
    });
    setSelected((sel) => {
      const q = sel && quotes.find((x) => {
        const [, expiry, strike, type] = x.key.split('|');
        return expiry === sel.expiry && Math.abs(Number(strike) - sel.option.strike) < 0.0005 && type === ctxRef.current.optionType;
      });
      return sel && q ? { ...sel, option: patch(sel.option, q) } : sel;
    });
    setUpdatedAt(Date.now());
  }, []);

  // Live stream: with Moomoo the local server pushes each contract's bid and ask the moment OpenD sends it
  const lastStreamAt = useRef(0);
  const [streaming, setStreaming] = useState(false);
  const streamRef = useRef<{ close: () => void; keys: Set<string> } | null>(null);
  useEffect(() => {
    if (source !== 'moomoo' || !liveKeys) return;
    const wanted = liveKeys.split(',');
    const cur = streamRef.current;
    // already streaming everything on screen: keep that connection (re-ranking must not reconnect every second)
    if (cur && wanted.every((k) => cur.keys.has(k))) return;
    cur?.close();
    const keys = new Set([...(cur ? [...cur.keys] : []), ...wanted].slice(-20));
    const close = marketData.openStream({ contracts: [...keys].join(',') }, (event, data) => {
      if (event === 'contract') {
        lastStreamAt.current = Date.now();
        setStreaming(true);
        applyQuotes([data as LiveQuote]);
      } else if (event === 'problem') {
        setStreaming(false);
      }
    });
    streamRef.current = { close, keys };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, liveKeys, applyQuotes]);
  useEffect(
    () => () => {
      streamRef.current?.close();
      streamRef.current = null;
      setStreaming(false);
    },
    [symbol, source]
  );

  // The 3-second refresh stays as the backup: it only runs when nothing has been pushed lately
  useEffect(() => {
    if (source !== 'moomoo' || !liveKeys) return;
    let cancelled = false;
    const poll = async () => {
      if (Date.now() - lastStreamAt.current < 6000) return;
      setStreaming(false);
      const quotes = await marketData.getOptionQuotes(liveKeys.split(','));
      if (!cancelled) applyQuotes(quotes);
    };
    const id = setInterval(() => void poll(), 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, liveKeys, symbol, optionType, applyQuotes]);

  const select = (expiry: string, option: OptionChainData) => setSelected({ expiry, option });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) {
      alert('Please select a contract');
      return;
    }
    const qty = parseInt(quantity);
    if (isNaN(qty) || qty < 1) {
      alert('Please enter a valid quantity');
      return;
    }
    const premium = fillPrice(selected.option);
    if (premium * qty * 100 > balance) {
      alert('Insufficient balance');
      return;
    }
    onBuyOption({
      symbol,
      type: optionType,
      strike: selected.option.strike,
      expiry: selected.expiry,
      premium,
      quantity: qty,
      // Volatility implied by the price paid, so the position starts at ~$0 P/L
      impliedVolatility:
        solveIv(optionType, currentPrice, selected.option.strike, premium, yearsToExpiry(selected.expiry)) ??
        selected.option.impliedVolatility,
    });
    setQuantity('1');
    setSelected(null);
  };

  const premium = selected ? fillPrice(selected.option) : 0;
  const estimatedCost = premium * (parseInt(quantity || '1') || 0) * 100;

  const selectedRating: RatedOption | undefined = selected
    ? ranked.find((r) => r.expiry === selected.expiry && r.contract.strike === selected.option.strike)
    : undefined;

  const isSelected = (expiry: string, strike: number) =>
    selected?.expiry === expiry && selected.option.strike === strike;

  return (
    <div className="options-panel">
      <h3>Options Trading</h3>

      <OptionsDirectionGuide
        symbol={symbol}
        data={chartData}
        chartLabel={chartLabel}
        onUseSuggestion={(side) => { setOptionType(side); setView('best'); setSelected(null); }}
      />

      <form onSubmit={handleSubmit} className="options-form">
        <div className="form-group">
          <label>Option Type</label>
          <div className="option-type-selector">
            <button
              type="button"
              className={optionType === 'call' ? 'active call' : 'call'}
              onClick={() => { setOptionType('call'); setSelected(null); }}
            >
              CALL
            </button>
            <button
              type="button"
              className={optionType === 'put' ? 'active put' : 'put'}
              onClick={() => { setOptionType('put'); setSelected(null); }}
            >
              PUT
            </button>
          </div>
        </div>

        {source && (
          <div className={`options-source ${source === 'moomoo' ? 'live' : ''}`}>
            {source === 'moomoo'
              ? `Prices: Moomoo, ${streaming ? 'live stream' : 'live'}${updatedAt ? ` · updated ${new Date(updatedAt).toLocaleTimeString()}` : ''}`
              : 'Prices: Yahoo (delayed, can be minutes behind)'}
          </div>
        )}

        <div className="view-tabs">
          <button type="button" className={view === 'best' ? 'active' : ''} onClick={() => setView('best')}>
            ⭐ Best OTM
          </button>
          <button type="button" className={view === 'zero' ? 'active' : ''} onClick={() => setView('zero')}>
            ⚡ 0DTE
          </button>
          <button type="button" className={view === 'horizon' ? 'active' : ''} onClick={() => setView('horizon')}>
            🧭 By horizon
          </button>
          <button type="button" className={view === 'chain' ? 'active' : ''} onClick={() => setView('chain')}>
            Full chain
          </button>
          <button type="button" className={view === 'log' ? 'active' : ''} onClick={() => setView('log')}>
            📒 Pick log
          </button>
        </div>

        {view === 'chain' && (
          <div className="form-group">
            <label>Expiry Date</label>
            <select value={chainExpiry} onChange={(e) => setChainExpiry(e.target.value)} disabled={loading}>
              {expiryDates.map((date) => (
                <option key={date} value={date}>
                  {fmtExpiry(date)} ({Math.round(daysToExpiry(date))}d)
                </option>
              ))}
            </select>
          </div>
        )}

        {view === 'log' ? (
          <PickLogView picks={picks} onCleared={() => setPicks([])} />
        ) : view === 'horizon' ? (
          <div className="best-list">
            <div className="horizon-chips">
              <button type="button" onClick={() => setView('zero')} title="Contracts expiring today">0DTE</button>
              {HORIZONS.map((h) => (
                <button key={h.id} type="button" className={h.id === horizonId ? 'active' : ''} onClick={() => { setHorizonId(h.id); setSelected(null); }}>{h.label}</button>
              ))}
            </div>
            <div className="best-note">
              <b>{horizon.label}</b> {optionType}s: {horizon.note} Ranked on cost of the exposure (spread, delta near {horizon.delta.toFixed(2)}, break-even
              and time value lost per day). It does not say which way the stock will go: pick CALL or PUT yourself, above.
            </div>
            {!expiryDates.length ? (
              <div className="no-data">{loading ? 'Loading options chain...' : error || 'No expirations loaded yet'}</div>
            ) : horizonPicks.length === 0 ? (
              <div className="no-data">
                {horizonExpiries(horizon, expiryDates).length === 0
                  ? `${symbol} has no expiry ${horizon.minDte}–${horizon.maxDte} days out`
                  : 'No liquid contract fits this horizon right now (or the chains are still loading)'}
              </div>
            ) : (
              horizonPicks.map((r) => (
                <div
                  key={`${r.expiry}-${r.contract.strike}`}
                  className={`best-row ${isSelected(r.expiry, r.contract.strike) ? 'selected' : ''}`}
                  onClick={() => select(r.expiry, r.contract)}
                >
                  <span className={`grade grade-${r.grade}`} title={`Score ${r.score.toFixed(0)}/100`}>{r.grade}<small>{r.score.toFixed(0)}</small></span>
                  <div className="best-main">
                    <div className="best-title">
                      ${r.contract.strike.toFixed(2)} {optionType.toUpperCase()} {r.itm ? <small>ITM</small> : <small>OTM</small>}
                      <span className="best-expiry">{fmtExpiry(r.expiry)} · {Math.round(r.dte)}d</span>
                    </div>
                    <div className="best-stats">
                      <span>Δ {r.delta.toFixed(2)}</span>
                      <span>Spread {(r.spreadPct * 100).toFixed(0)}%</span>
                      <span>Time value {(r.extrinsicPct * 100).toFixed(0)}% of price</span>
                      <span>Decay ≈{(r.decayPerDay * 100).toFixed(1)}%/day</span>
                      <span>B/E ${r.breakeven.toFixed(2)} ({r.breakevenMove >= 0 ? '+' : ''}{(r.breakevenMove * 100).toFixed(1)}%)</span>
                      <span>Max loss ${r.maxLoss.toFixed(0)}</span>
                      <span>Bid ${r.contract.bid.toFixed(2)} / Ask ${r.contract.ask.toFixed(2)}</span>
                      <span>Vol {r.contract.volume.toLocaleString()}</span>
                      <span>OI {r.contract.openInterest.toLocaleString()}</span>
                    </div>
                  </div>
                  <span className="best-price">${r.mid.toFixed(2)}</span>
                </div>
              ))
            )}
          </div>
        ) : view === 'zero' ? (
          <div className="best-list">
            <div className="best-note">
              Contracts that expire today ({zeroExpiry || todayEt.date}), best calls and puts rated on spread, delta and
              breakeven. They can lose most of their value within hours; spreads and fast moves decide the result.
            </div>
            {!expiryDates.length ? (
              <div className="no-data">{loading ? 'Loading options chain...' : error || 'No expirations loaded yet'}</div>
            ) : marketClosed ? (
              <div className="no-data">The market is closed, so there are no live 0DTE contracts. Today's contracts have expired or will list on the next trading day.</div>
            ) : !zeroExpiry ? (
              <div className="no-data">
                {symbol} has no contracts expiring today{expiryDates[0] ? ` (the next expiry is ${fmtExpiry(expiryDates[0])})` : ''}. Daily expiries are listed for names like SPY and QQQ.
              </div>
            ) : !zeroChain ? (
              <div className="no-data">Loading today's contracts...</div>
            ) : (
              (['call', 'put'] as OptionSide[]).map((side) => (
                <div key={side}>
                  <div className="best-note"><b>{side === 'call' ? 'Best calls' : 'Best puts'}</b></div>
                  {zeroBest[side].length === 0 && <div className="no-data">No liquid out-of-the-money {side}s expiring today right now</div>}
                  {zeroBest[side].map((r) => (
                    <div
                      key={`${side}-${r.contract.strike}`}
                      className={`best-row ${optionType === side && isSelected(r.expiry, r.contract.strike) ? 'selected' : ''}`}
                      onClick={() => { setOptionType(side); select(r.expiry, r.contract); }}
                    >
                      <span className={`grade grade-${r.grade}`} title={`Score ${r.score.toFixed(0)}/100`}>
                        {r.grade}
                        <small>{r.score.toFixed(0)}</small>
                      </span>
                      <div className="best-main">
                        <div className="best-title">
                          ${r.contract.strike.toFixed(2)} {side.toUpperCase()}
                          <span className="best-expiry">0DTE</span>
                        </div>
                        <div className="best-stats">
                          <span>Δ {r.delta.toFixed(2)}</span>
                          <span>Spread {(r.spreadPct * 100).toFixed(0)}%</span>
                          <span>B/E {(r.breakevenMove * 100).toFixed(2)}%</span>
                          <span>Bid ${r.contract.bid.toFixed(2)} / Ask ${r.contract.ask.toFixed(2)}</span>
                          <span>Vol {r.contract.volume.toLocaleString()}</span>
                          <span>OI {r.contract.openInterest.toLocaleString()}</span>
                        </div>
                      </div>
                      <span className="best-price">${r.mid.toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
        ) : loading && Object.keys(chains).length === 0 ? (
          <div className="loading">Loading options chain...</div>
        ) : error && Object.keys(chains).length === 0 ? (
          <div className="no-data">{error}</div>
        ) : view === 'best' ? (
          ranked.length > 0 ? (
            <div className="best-list">
              <div className="best-note">
                Top out-of-the-money {optionType}s across the next few expiries, rated 0-100 on liquidity,
                delta, breakeven and time.
              </div>
              {ranked.map((r) => (
                <div
                  key={`${r.expiry}-${r.contract.strike}`}
                  className={`best-row ${isSelected(r.expiry, r.contract.strike) ? 'selected' : ''}`}
                  onClick={() => select(r.expiry, r.contract)}
                >
                  <span className={`grade grade-${r.grade}`} title={`Score ${r.score.toFixed(0)}/100`}>
                    {r.grade}
                    <small>{r.score.toFixed(0)}</small>
                  </span>
                  <div className="best-main">
                    <div className="best-title">
                      ${r.contract.strike.toFixed(2)} {optionType.toUpperCase()}
                      <span className="best-expiry">{fmtExpiry(r.expiry)} · {Math.round(r.dte)}d</span>
                    </div>
                    <div className="best-stats">
                      <span>Δ {r.delta.toFixed(2)}</span>
                      <span>Spread {(r.spreadPct * 100).toFixed(0)}%</span>
                      <span>B/E {(r.breakevenMove * 100).toFixed(1)}%</span>
                      <span>Bid ${r.contract.bid.toFixed(2)} / Ask ${r.contract.ask.toFixed(2)}</span>
                      <span>Vol {r.contract.volume.toLocaleString()}</span>
                      <span>OI {r.contract.openInterest.toLocaleString()}</span>
                    </div>
                  </div>
                  <span className="best-price">${r.mid.toFixed(2)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="no-data">No liquid out-of-the-money {optionType}s found right now</div>
          )
        ) : chainRows.length > 0 ? (
          <div className="options-chain">
            <div className="chain-header">
              <span>Strike</span>
              <span>Last</span>
              <span>Bid/Ask</span>
              <span>Vol</span>
            </div>
            <div className="chain-list">
              {chainRows.map((option) => (
                <div
                  key={option.strike}
                  className={`chain-row ${isSelected(chainExpiry, option.strike) ? 'selected' : ''} ${option.inTheMoney ? 'itm' : 'otm'}`}
                  onClick={() => select(chainExpiry, option)}
                >
                  <span className="strike">${option.strike.toFixed(2)}</span>
                  <span className="last">${option.lastPrice.toFixed(2)}</span>
                  <span className="bid-ask">
                    ${option.bid.toFixed(2)}/${option.ask.toFixed(2)}
                  </span>
                  <span className="volume">{option.volume.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="no-data">No options data available</div>
        )}

        {selected && (
          <>
            <div className="selected-option-info">
              <h4>
                Selected Option
                {selectedRating && (
                  <span className={`grade grade-${selectedRating.grade} inline`}>{selectedRating.grade}</span>
                )}
              </h4>
              <div className="info-grid">
                <div>
                  <label>Strike:</label>
                  <span>${selected.option.strike.toFixed(2)}</span>
                </div>
                <div>
                  <label>Expiry:</label>
                  <span>{fmtExpiry(selected.expiry)}</span>
                </div>
                <div>
                  <label>Premium (mid):</label>
                  <span>${premium.toFixed(2)}</span>
                </div>
                <div>
                  <label>IV:</label>
                  <span>{(selected.option.impliedVolatility * 100).toFixed(1)}%</span>
                </div>
                <div>
                  <label>OI:</label>
                  <span>{selected.option.openInterest.toLocaleString()}</span>
                </div>
                {selectedRating && (
                  <div>
                    <label>Breakeven:</label>
                    <span>
                      ${(optionType === 'call' ? selected.option.strike + premium : selected.option.strike - premium).toFixed(2)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <OptionPnlEstimate
              side={optionType}
              spot={currentPrice}
              strike={selected.option.strike}
              premium={premium}
              contracts={parseInt(quantity) || 1}
              iv={selected.option.impliedVolatility}
              years={yearsToExpiry(selected.expiry)}
            />

            <div className="form-group">
              <label>Number of Contracts</label>
              <input
                type="number"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                min="1"
                step="1"
                required
              />
            </div>

            <div className="option-summary">
              <div className="summary-row">
                <span>Current Price:</span>
                <span className="value">${currentPrice.toFixed(2)}</span>
              </div>
              <div className="summary-row">
                <span>Total Cost:</span>
                <span className="value">${estimatedCost.toFixed(2)}</span>
              </div>
              <div className="summary-row">
                <span>Available Balance:</span>
                <span className="value">${balance.toFixed(2)}</span>
              </div>
              <div className="summary-info">
                Each contract represents 100 shares. Filled at the bid/ask midpoint.
              </div>
            </div>

            <button
              type="submit"
              className={`submit-btn ${optionType}`}
              disabled={estimatedCost > balance}
            >
              Buy {optionType.toUpperCase()} Option
            </button>
          </>
        )}
      </form>
    </div>
  );
};
