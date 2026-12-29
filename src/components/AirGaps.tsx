import { sourceLabel } from '../services/realMarketData';
import React, { useCallback, useMemo, useState } from 'react';
import { AirGapSetup, CurlSetup, TREND_HINT, trendNote } from '../utils/airGap';
import { RUSSELL_3000, UNIVERSES, listNote, parseSymbolList } from '../utils/universes';
import { GapAlert, GapSettings } from '../hooks/useAirGapScanner';
import { playAlert, enableSound } from '../utils/alertSound';
import { SCAN_TFS, asOfText, marketClosed, tfHint } from '../utils/airGapTimeframes';
import type { AirGapCardData } from '../utils/airGapCard';
import { AirGapCardDialog } from './AirGapCardDialog';
import './AirGaps.css';

interface Props {
  settings: GapSettings;
  update: (patch: Partial<GapSettings>) => void;
  ranked: AirGapSetup[];
  setupCount: number;
  /** On, but the data source stopped answering */
  stalled: boolean;
  progress: { done: number; total: number; failed: number; minsLeft: number };
  /** Time of the newest candle among the setups */
  dataAsOf: number;
  updatedAt: number;
  board: GapAlert[];
  curls: CurlSetup[];
  clearBoard: () => void;
  listInfo: Record<string, { source: 'moomoo' | 'fallback'; count: number; note?: string }>;
  russell: string[];
  setRussell: (symbols: string[]) => void;
  activeSymbol: string;
  onSelect: (symbol: string) => void;
  /** Opens the full-screen dashboard */
  onOpenDashboard: () => void;
}

type View = 'top3' | 'top10' | 'all' | 'alerts' | 'curl';

const money = (n: number) => n.toFixed(2);
const time = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const STATE: Record<AirGapSetup['state'], string> = { setup: 'SETUP', entry: 'ENTRY', running: 'RUNNING', target: 'TARGET' };

const Row: React.FC<{ s: AirGapSetup; rank?: number; active: boolean; onSelect: (s: string) => void; onCard: () => void }> = ({ s, rank, active, onSelect, onCard }) => (
  <div className="ag-item">
  <button type="button" className={`ag-row ${s.side} ${active ? 'active' : ''}`} onClick={() => onSelect(s.symbol)}>
    <div className="ag-top">
      {rank !== undefined && <i className="ag-rank">{rank}</i>}
      <b>{s.symbol}</b>
      <span className={`ag-side ${s.side}`}>{s.side === 'long' ? '▲ LONG' : '▼ SHORT'}</span>
      <span className={`ag-state ${s.state}`}>{STATE[s.state]}</span>
      <span className="ag-price">${money(s.price)}</span>
    </div>
    <div className="ag-mid">
      <span>Target <b>${money(s.target)}</b> <small>({s.targetLabel})</small></span>
      <span>Room <b>${money(s.room)}</b> <small>{s.roomPct.toFixed(1)}% · {s.roomAtr.toFixed(1)} ATR</small></span>
      <span title="Room to the target divided by the risk to the stop">R/R <b className={s.rr >= 2 ? 'up' : s.rr < 1 ? 'down' : ''}>{s.rr.toFixed(1)}</b> <small>risk ${money(s.risk)}</small></span>
    </div>
    <div className="ag-bar" title={`Air gap from $${money(s.gapFrom)} to $${money(s.gapTo)}`}>
      <i style={{ width: `${Math.min(100, (s.roomAtr / 6) * 100)}%` }} />
    </div>
    <div className="ag-bot">
      <span>Entry ${money(s.entry)} · Stop ${money(s.stop)}</span>
      <span title="Average daily range left today, against the room to the target">
        {s.atrLeft === null ? 'ATR left —' : `ATR left $${money(s.atrLeft)}`}
        {s.reach !== null && <b className={s.reach >= 1 ? 'up' : 'down'}> {s.reach >= 1 ? '✓ covers' : '✗ short'}</b>}
      </span>
      <span className={`ag-src ${s.source}`} title={s.source === 'yahoo' ? 'Candles from Yahoo (can be delayed)' : `Candles from ${sourceLabel(s.source)}`}>{s.source === 'yahoo' ? 'Yahoo' : `${sourceLabel(s.source)} live`}</span>
      {trendNote(s) && <span className="ag-warn" title={TREND_HINT}>{trendNote(s)!.full}</span>}
    </div>
  </button>
  <button type="button" className="ag-card-btn" onClick={onCard} title={`Copy or download the ${s.symbol} idea as a card`} aria-label={`${s.symbol} card`}>🖼</button>
  </div>
);

/**
 * Air Gap scanner: symbols whose price sits in front of a stretch of empty space before the next EMA cloud, ranked by room
 * to the target and the day's range left. Alerts (with sound) for new entries and target hits are kept in a board for the day.
 */
export const AirGaps: React.FC<Props> = ({ settings, update, ranked, setupCount, progress, stalled, dataAsOf, updatedAt, board, curls, clearBoard, listInfo, russell, setRussell, activeSymbol, onSelect, onOpenDashboard }) => {
  const [view, setView] = useState<View>('top10');
  // the card on screen: a snapshot, so it does not change while the scan goes on
  const [card, setCard] = useState<AirGapCardData | null>(null);
  const closeCard = useCallback(() => setCard(null), []);
  const cardBase = () => ({ list: UNIVERSES.find((u) => u.id === settings.universe)?.label ?? '', tf: settings.interval, madeAt: Date.now() });
  const [paste, setPaste] = useState('');
  const [importMsg, setImportMsg] = useState('');
  const importText = (text: string) => {
    const list = parseSymbolList(text);
    if (list.length < 10) {
      setImportMsg('Found fewer than 10 tickers: choose the holdings CSV or paste a list of tickers.');
      return;
    }
    setRussell(list);
    setPaste('');
    setImportMsg(`Imported ${list.length} tickers.`);
  };
  const shown = useMemo(() => (view === 'top3' ? ranked.slice(0, 3) : view === 'top10' ? ranked.slice(0, 10) : ranked.slice(0, 80)), [ranked, view]);
  const scanning = settings.running && progress.total > 0 && progress.done < progress.total;

  return (
    <div className="airgaps">
      <div className="ag-head">
        <h3>↕ Air gaps</h3>
        <button type="button" className="ag-dash" onClick={onOpenDashboard} title="Full-screen dashboard: markets, top 3 cards, alerts and the ranked table">⤢ Dashboard</button>
        <button type="button" className={`ag-run ${settings.running ? 'on' : ''}`} onClick={() => { if (!settings.running) enableSound(); update({ running: !settings.running }); }}>
          {settings.running ? '■ Stop' : '▶ Start scan'}
        </button>
      </div>

      <div className="ag-controls">
        <label>List
          <select value={settings.universe} onChange={(e) => update({ universe: e.target.value as GapSettings['universe'] })}>
            {UNIVERSES.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
          </select>
        </label>
        <label>Candles
          <select value={settings.interval} onChange={(e) => update({ interval: e.target.value as GapSettings['interval'] })}>
            {SCAN_TFS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <label title="Fewest ATRs of empty space for a setup to be listed and alert">Min room
          <input type="number" min={0.5} max={6} step={0.5} value={settings.minRoomAtr} onChange={(e) => update({ minRoomAtr: Math.max(0.5, Math.min(6, parseFloat(e.target.value) || 1.5)) })} />
          <small>ATR</small>
        </label>
        <label className="ag-sound" title="A soft beep when a symbol newly shows a possible 5/12 curl">
          <input type="checkbox" checked={settings.curlSound} onChange={(e) => { update({ curlSound: e.target.checked }); if (e.target.checked) { enableSound(); playAlert('curl'); } }} />
          ∿ Curl sound
        </label>
        <label className="ag-sound" title="Raise alerts only from 9:25 ET to the close on weekdays">
          <input type="checkbox" checked={settings.alertsFrom925} onChange={(e) => update({ alertsFrom925: e.target.checked })} />
          ⏰ Alerts from 9:25 ET
        </label>
        <label className="ag-sound">
          <input type="checkbox" checked={settings.sound} onChange={(e) => { update({ sound: e.target.checked }); if (e.target.checked) { enableSound(); playAlert('entry'); } }} />
          🔔 Sound
        </label>
      </div>

      {settings.universe !== 'watchlist' && <div className="ag-source">{listNote(settings.universe, listInfo, russell)}</div>}

      {settings.universe === 'russell' && (
        <details className="ag-import">
          <summary>Use my own list instead</summary>
          <p>Choose a file with a ticker column (or a plain list), or paste tickers.</p>
          <input type="file" accept=".csv,.txt,text/csv,text/plain" aria-label="Choose a holdings file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(importText); e.target.value = ''; }} />
          <textarea value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="…or paste tickers separated by spaces, commas or lines" rows={2} />
          {paste.trim() && <button type="button" onClick={() => importText(paste)}>Import pasted list</button>}
          {russell.length > 0 && <button type="button" onClick={() => { setRussell([]); setImportMsg(''); }}>Back to the built-in list ({RUSSELL_3000.length.toLocaleString('en-US')})</button>}
          {importMsg && <small>{importMsg}</small>}
        </details>
      )}

      {settings.running && (
        <div className="ag-progress">
          {stalled ? (
            <span>The data source is not answering. The scan is still on and tries again every 30 seconds.</span>
          ) : scanning ? (
            <>
              <div className="ag-prog-bar"><i style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div>
              <span>Scanning {progress.done} / {progress.total}{progress.failed ? ` · ${progress.failed} skipped` : ''}{progress.minsLeft ? ` · about ${progress.minsLeft} min left` : ''}</span>
            </>
          ) : (
            <span>
              {setupCount} with an air gap · best candidates refresh every 30 s{updatedAt ? ` · updated ${time(updatedAt)} ET` : ''}
              {dataAsOf && marketClosed() ? ` · market closed: candles as of ${asOfText(dataAsOf, settings.interval)}` : ''}
            </span>
          )}
        </div>
      )}

      {tfHint(settings.interval, progress.total) && <div className="ag-source warn">{tfHint(settings.interval, progress.total)}</div>}

      <div className="ag-tabs">
        {([['top3', 'Top 3'], ['top10', 'Top 10'], ['all', 'All'], ['alerts', `Alerts ${board.length}`], ['curl', `Curl ${curls.length}`]] as [View, string][]).map(([id, label]) => (
          <button key={id} type="button" className={view === id ? 'active' : ''} onClick={() => setView(id)}>{label}</button>
        ))}
      </div>

      {(view === 'curl' ? curls.length : view === 'alerts' ? board.length : shown.length) > 0 && (
        <button
          type="button"
          className="ag-list-card"
          onClick={() =>
            setCard(
              view === 'curl' ? { ...cardBase(), kind: 'curls', rows: curls }
                : view === 'alerts' ? { ...cardBase(), kind: 'alerts', rows: board }
                  : { ...cardBase(), kind: 'setups', title: view === 'top3' ? 'Top 3 air gaps' : 'Top 10 air gaps', rows: ranked.slice(0, view === 'top3' ? 3 : 10) }
            )
          }
        >
          🖼 {view === 'curl' ? 'Curl' : view === 'alerts' ? 'Alerts' : view === 'top3' ? 'Top 3' : 'Top 10'} card: copy or download
        </button>
      )}

      {view === 'curl' ? (
        <div className="ag-list">
          {curls.length === 0 ? (
            <div className="ag-empty">{settings.running ? 'No symbol has a 5 and 12 EMA about to cross right now.' : 'Press Start scan. Symbols whose 5 and 12 EMA are about to cross are listed here.'}</div>
          ) : (
            curls.map((c) => (
              <button key={c.symbol} type="button" className={`ag-alert ${c.side === 'up' ? 'long' : 'short'}`} onClick={() => onSelect(c.symbol)}>
                <b>{c.symbol}</b>
                <span className={`ag-side ${c.side === 'up' ? 'long' : 'short'}`}>{c.side === 'up' ? '▲ curling up' : '▼ curling down'}</span>
                <span>${money(c.price)} · gap {c.gapAtr.toFixed(2)} ATR{c.eta !== null ? ` · cross in ~${c.eta} bar${c.eta === 1 ? '' : 's'}` : ''}</span>
              </button>
            ))
          )}
        </div>
      ) : view === 'alerts' ? (
        <div className="ag-list">
          {board.length === 0 ? (
            <div className="ag-empty">No alerts yet today. New entries and target hits appear here, with a sound if it is on.</div>
          ) : (
            <>
              {board.map((a) => (
                <button key={a.id} type="button" className={`ag-alert ${a.type} ${a.side}`} onClick={() => onSelect(a.symbol)}>
                  <span className="ag-at">{time(a.time)}</span>
                  <b>{a.symbol}</b>
                  <span>{a.type === 'entry' ? `${a.side === 'long' ? '▲' : '▼'} entry $${money(a.entry)} → ${a.targetLabel} $${money(a.target)} (${a.roomAtr.toFixed(1)} ATR)` : `🎯 target hit $${money(a.target)}`}</span>
                </button>
              ))}
              <button type="button" className="ag-clear" onClick={clearBoard}>Clear today's alerts</button>
            </>
          )}
        </div>
      ) : (
        <div className="ag-list">
          {!settings.running && ranked.length === 0 ? (
            <div className="ag-empty">Press <b>Start scan</b>. It checks every symbol in the list for empty space between its EMA clouds and ranks the best.</div>
          ) : shown.length === 0 ? (
            <div className="ag-empty">{scanning ? 'Scanning…' : `No setup with at least ${settings.minRoomAtr} ATR of room right now.`}</div>
          ) : (
            shown.map((s, i) => <Row key={s.symbol} s={s} rank={view === 'all' ? undefined : i + 1} active={s.symbol === activeSymbol} onSelect={onSelect} onCard={() => setCard({ ...cardBase(), kind: 'idea', setup: s, rank: view === 'all' ? undefined : i + 1 })} />)
          )}
        </div>
      )}

      {card && <AirGapCardDialog data={card} onClose={closeCard} />}

      <div className="ag-note">
        Air gap: empty space between two EMA clouds (5/12, 34/50, 72/89, 180/200). When price is on the far side of its own cloud and
        the next cloud is far away, nothing stands in the way, and that cloud's near edge is the target. Ranked by room (in ATRs) and
        how much of the day's usual range is left. The full lists are built in; Moomoo's own are used when it has them. With Schwab, a full pass takes roughly 6 to 10 minutes for
        the Nasdaq 100 + S&P 500 and 30 to 60 for the Russell 3000, because Schwab limits requests per minute. The largest companies come first and the best candidates
        are re-read along the way. A rule-based screen, not a prediction or advice.
      </div>
    </div>
  );
};
