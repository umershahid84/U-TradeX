import { sourceLabel } from '../services/realMarketData';
import React, { useMemo, useState } from 'react';
import { AirGapSetup, CurlSetup } from '../utils/airGap';
import { UNIVERSES, parseSymbolList } from '../utils/universes';
import { GapAlert, GapSettings } from '../hooks/useAirGapScanner';
import { playAlert, enableSound } from '../utils/alertSound';
import './AirGaps.css';

interface Props {
  settings: GapSettings;
  update: (patch: Partial<GapSettings>) => void;
  ranked: AirGapSetup[];
  setupCount: number;
  progress: { done: number; total: number; failed: number };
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

const Row: React.FC<{ s: AirGapSetup; rank?: number; active: boolean; onSelect: (s: string) => void }> = ({ s, rank, active, onSelect }) => (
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
      {!s.aligned && <span className="ag-warn">against trend</span>}
    </div>
  </button>
);

/**
 * Air Gap scanner: symbols whose price sits in front of a stretch of empty space before the next EMA cloud, ranked by room
 * to the target and the day's range left. Alerts (with sound) for new entries and target hits are kept in a board for the day.
 */
export const AirGaps: React.FC<Props> = ({ settings, update, ranked, setupCount, progress, dataAsOf, updatedAt, board, curls, clearBoard, listInfo, russell, setRussell, activeSymbol, onSelect, onOpenDashboard }) => {
  const [view, setView] = useState<View>('top10');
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
            <option value="5m">5 min</option>
            <option value="15m">15 min</option>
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

      {(() => {
        const name = settings.universe === 'ndx' ? 'ndx' : settings.universe === 'sp500' ? 'sp500' : settings.universe === 'russell' ? 'russell3000' : settings.universe === 'both' ? 'sp500' : '';
        const info = name ? listInfo[name] : undefined;
        if (!info) return null;
        return (
          <div className={`ag-source ${info.source}`}>
            {info.source === 'moomoo' ? `✓ List from Moomoo: ${info.count} symbols${info.note ? ` (${info.note})` : ''}` : `List: ${settings.universe === 'russell' ? 'imported' : 'built-in, approximate'} (${info.count} symbols). Moomoo gave none${info.note ? `: ${info.note}` : ''}`}
          </div>
        );
      })()}

      {settings.universe === 'russell' && listInfo.russell3000?.source !== 'moomoo' && (
        <div className="ag-import">
          <div>
            <b>{russell.length ? `${russell.length} tickers imported` : 'No list yet'}</b>
            {russell.length > 0 && <span> · about {Math.max(1, Math.round(russell.length / 800))}–{Math.max(2, Math.round(russell.length / 500))} min per full pass</span>}
          </div>
          <p>
            Moomoo did not supply the Russell 3000 list, so import it: on the{' '}
            <a href="https://www.ishares.com/us/products/239714/ishares-russell-3000-etf" target="_blank" rel="noreferrer">iShares IWV page</a>{' '}
            use <em>Detailed Holdings and Analytics → Download</em>, then choose the file here (or paste tickers).
          </p>
          <input type="file" accept=".csv,.txt,text/csv,text/plain" aria-label="Choose a holdings file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(importText); e.target.value = ''; }} />
          <textarea value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="…or paste tickers separated by spaces, commas or lines" rows={2} />
          {paste.trim() && <button type="button" onClick={() => importText(paste)}>Import pasted list</button>}
          {importMsg && <small>{importMsg}</small>}
        </div>
      )}

      {settings.running && (
        <div className="ag-progress">
          {scanning ? (
            <>
              <div className="ag-prog-bar"><i style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div>
              <span>Scanning {progress.done} / {progress.total}{progress.failed ? ` · ${progress.failed} skipped` : ''}</span>
            </>
          ) : (
            <span>
              {setupCount} with an air gap · best candidates refresh every 30 s{updatedAt ? ` · updated ${time(updatedAt)} ET` : ''}
              {dataAsOf && Date.now() - dataAsOf > 25 * 60_000 ? ` · market closed: candles as of ${time(dataAsOf)} ET, no alerts` : ''}
            </span>
          )}
        </div>
      )}

      <div className="ag-tabs">
        {([['top3', 'Top 3'], ['top10', 'Top 10'], ['all', 'All'], ['alerts', `Alerts ${board.length}`], ['curl', `Curl ${curls.length}`]] as [View, string][]).map(([id, label]) => (
          <button key={id} type="button" className={view === id ? 'active' : ''} onClick={() => setView(id)}>{label}</button>
        ))}
      </div>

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
            shown.map((s, i) => <Row key={s.symbol} s={s} rank={view === 'all' ? undefined : i + 1} active={s.symbol === activeSymbol} onSelect={onSelect} />)
          )}
        </div>
      )}

      <div className="ag-note">
        Air gap: empty space between two EMA clouds (5/12, 34/50, 72/89, 180/200). When price is on the far side of its own cloud and
        the next cloud is far away, nothing stands in the way, and that cloud's near edge is the target. Ranked by room (in ATRs) and
        how much of the day's usual range is left. Lists come from Moomoo when it is connected. Candles: a full pass reads your data source once for every
        symbol; the best candidates are then re-read from Moomoo's live candles (a limited number at a time, so your live
        prices are not starved). Each row says which it used. A pass over the Nasdaq 100 and S&amp;P 500 takes a minute or two. A rule-based screen, not a prediction or advice.
      </div>
    </div>
  );
};
