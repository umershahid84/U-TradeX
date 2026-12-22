import { createPortal } from 'react-dom';
import React, { useEffect, useState } from 'react';
import { GkSymbol, useGatekeeper } from '../hooks/useGatekeeper';
import { fmtMoney, fmtPacific, gatekeeperAdvice } from '../utils/gatekeeper';
import { GatekeeperCardDialog } from './GatekeeperCardDialog';
import { GexChart } from './GexChart';
import './Gatekeeper.css';

const price = (n: number) => `$${n.toFixed(2)}`;
const num = (n: number | null | undefined) => (n === null || n === undefined ? '—' : price(n));

const STATE_NOTE: Record<string, string> = {
  WATCH: 'Price has not reached the node yet',
  TESTING: 'Price is testing the node and is closing beyond it',
  REJECT: 'The node is holding: candles close back on the approach side',
  BREAK: 'Price closed through the node: it has flipped',
};

/** The Gatekeeper setup and the gamma picture around it (SPY or QQQ): the rule, the test count, levels, ranges and agreement. */
const FIXED = ['SPY', 'QQQ', 'SPX', 'XSP'];

export const Gatekeeper: React.FC = () => {
  const [symbol, setSymbol] = useState<GkSymbol>(() => {
    try { return localStorage.getItem('gatekeeperSymbol') || 'SPY'; } catch { return 'SPY'; }
  });
  const [typed, setTyped] = useState('');
  const pick = (s: string) => {
    const v = s.trim().toUpperCase().replace(/^\^/, '');
    if (!v) return;
    setSymbol(v);
    setTyped('');
    try { localStorage.setItem('gatekeeperSymbol', v); } catch { /* storage unavailable */ }
  };
  const { data: d, status, error, refresh } = useGatekeeper(symbol);
  const [cardOpen, setCardOpen] = useState(false);
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !cardOpen && setFull(false);
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [full, cardOpen]);

  const book = d?.book ?? null;
  const node = d?.node ?? null;
  const tr = d?.tracking ?? null;
  const spot = d?.spot ?? 0;
  const advice = d ? gatekeeperAdvice({ symbol: d.symbol, spot: d.spot, book: d.book, node: d.node, tracking: d.tracking, moves: d.moves, trinity: d.trinity }) : null;
  const regimePositive = !!book && book.net >= 0;

  // where the price sits between the put wall and the call wall (0% = at the put wall, 100% = at the call wall)
  const pw = book?.putWall ?? null, cw = book?.callWall ?? null;
  const pos = pw !== null && cw !== null && cw > pw ? Math.max(0, Math.min(100, ((spot - pw) / (cw - pw)) * 100)) : null;

  const tag = !node ? '' : tr?.state === 'BREAK' ? 'BREAKOUT' : 'MEAN REVERT';
  const distPct = node && spot ? ((spot - node.strike) / node.strike) * 100 : 0;
  const where = !node || !tr ? '' : tr.position === 'at' ? 'price is at the node' : tr.position === 'through' ? 'price is through the node' : `price is ${Math.abs(distPct).toFixed(2)}% ${distPct >= 0 ? 'above' : 'below'} the node`;
  const n = tr?.testNumber ?? 1;

  const content = (
    <div className={`gk ${full ? 'gk-full' : ''}`}>
      <div className="gk-head">
        <h3>Gatekeeper</h3>
        <span className="gk-sym">
          {FIXED.map((s) => (
            <button key={s} type="button" className={s === symbol ? 'on' : ''} onClick={() => pick(s)}>{s}</button>
          ))}
        </span>
        <form className={`gk-search ${FIXED.includes(symbol) ? '' : 'on'}`} onSubmit={(e) => { e.preventDefault(); pick(typed); }}>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={FIXED.includes(symbol) ? 'Any ticker…' : `${symbol} (type another)`} aria-label="Ticker symbol" />
        </form>
        <button type="button" className="gk-refresh" onClick={() => setCardOpen(true)} disabled={!d} title="Download or copy this card as an image">📤 Card</button>
        <button type="button" className="gk-refresh" onClick={refresh} title="Recheck now">↻</button>
        <button type="button" className="gk-refresh gk-fs" onClick={() => setFull((v) => !v)} title={full ? 'Back to the side panel (Esc)' : 'Full screen: everything in detail'}>{full ? '✕ Close' : '⤢ Full screen'}</button>
      </div>

      {status === 'loading' && !d && <div className="gk-note">Reading the {symbol} option chains…</div>}
      {status === 'error' && <div className="gk-err">{error || 'Could not load the data'}<br /><small>The Gatekeeper uses Moomoo data only (no Yahoo): it needs OpenD running on the computer that runs the app, with MOOMOO_ENABLED=true in .env.local.</small></div>}

      {d && (
        <>
          <div className="gk-cols">
          <div className="gk-col c1">
          <div className={`gk-card ${node ? `st-${tr?.state ?? 'WATCH'}` : 'none'}`}>
            <div className="gk-card-top">
              <b>GATEKEEPER · {d.symbol}</b>
              {node && <span className="gk-tag">{tag}</span>}
              {node && tr && <span className={`gk-state ${tr.state}`}>{tr.state}</span>}
            </div>
            {node && tr ? (
              <>
                {tr.since && <div className="gk-since">since {fmtPacific(tr.since)}</div>}
                <div className="gk-rule">
                  <b className="up">+GEX {node.strike} ({fmtMoney(node.gex)})</b> sits between spot <b>{price(spot)}</b> and the King <b>{node.king.strike}</b>
                  <div className="gk-where">{where} · {STATE_NOTE[tr.state]}</div>
                </div>
                <div className="gk-tests">
                  <span>Test #{n} of this node today</span>
                  <span>held {tr.held} · broke {tr.broke}</span>
                </div>
                <div className="gk-odds" title="A rule of thumb quoted by GEX tools. This app does not measure it.">
                  <span className={n === 1 ? 'on' : ''}>1st test<b>~66% hold</b></span>
                  <span className={n === 2 ? 'on' : ''}>2nd test<b>~66% hold</b></span>
                  <span className={n >= 3 ? 'on' : ''}>3rd test<b>flips</b></span>
                </div>
              </>
            ) : (
              <div className="gk-rule">No gatekeeper right now: no strike with large positive gamma (at least a quarter of the King's) sits between the price and the King{book?.king ? ` (${book.king.strike})` : ''}.</div>
            )}
          </div>

          {advice && (
            <div className={`gk-advice ${advice.action}`}>
              <div className="gk-adv-top">
                <b>{advice.action === 'WAIT' ? 'WAIT' : `LEAN ${advice.action}`}</b>
                {advice.action !== 'WAIT' && <span className="gk-adv-str">{advice.strength === 'stronger' ? 'more conditions line up' : 'fewer conditions line up'}</span>}
              </div>
              <p>{advice.headline}</p>
              {advice.why.length > 0 && <ul>{advice.why.map((w) => <li key={w}>{w}</li>)}</ul>}
              {advice.action !== 'WAIT' && (
                <div className="gk-adv-lines">
                  {advice.target !== null && <div><small>Target</small><b>{price(advice.target)}</b></div>}
                  {advice.stop && <div><small>Wrong if</small><b>{advice.stop}</b></div>}
                  {advice.rr !== null && <div><small>Reward / risk</small><b>~{advice.rr.toFixed(1)} to 1</b></div>}
                  <div className="wide"><small>Contract</small><b>{advice.contract}</b></div>
                </div>
              )}
              <details><summary>Read before using</summary><ul>{advice.cautions.map((c) => <li key={c}>{c}</li>)}</ul></details>
            </div>
          )}

          </div>
          <div className="gk-col c2">
          <div className="gk-grid">
            <div className={`gk-cell wide ${regimePositive ? 'pos' : 'neg'}`}>
              <small>Gamma regime</small>
              <b>{!book ? '—' : regimePositive ? 'Positive gamma · expect chop' : 'Negative gamma · expect bigger swings'}</b>
              {book && <em>net {fmtMoney(book.net)} per 1% move · price {book.zeroGamma === null ? '' : spot >= book.zeroGamma ? 'above' : 'below'} zero gamma</em>}
            </div>
            <div className="gk-cell"><small>{d.zeroIsToday ? '0DTE GEX' : `GEX, nearest expiry ${d.zeroExpiry.slice(5)}`}</small><b className={d.zero && d.zero.net < 0 ? 'down' : 'up'}>{d.zero ? fmtMoney(d.zero.net) : '—'}</b></div>
            <div className="gk-cell"><small>VEX (vanna, all / 0DTE)</small><b>{book ? fmtMoney(book.vex) : '—'} / {d.zero ? fmtMoney(d.zero.vex) : '—'}</b></div>
            <div className="gk-cell"><small>King (all expiries)</small><b>{book?.king ? `${book.king.strike} (${fmtMoney(book.king.net)})` : '—'}</b></div>
            <div className="gk-cell"><small>King (0DTE)</small><b>{d.zero?.king ? `${d.zero.king.strike} (${fmtMoney(d.zero.king.net)})` : '—'}</b></div>
            <div className="gk-cell"><small>Call wall</small><b className="up">{num(cw)}</b></div>
            <div className="gk-cell"><small>Put wall</small><b className="down">{num(pw)}</b></div>
            <div className="gk-cell wide"><small>Zero gamma</small><b>{num(book?.zeroGamma)}</b></div>
          </div>

          {pos !== null && (
            <div className="gk-range" title="Where the price sits between the put wall and the call wall">
              <div className="gk-range-bar"><i style={{ left: `${pos}%` }} /></div>
              <div className="gk-range-ends"><span className="down">Put wall {price(pw!)}</span><span>{price(spot)} · {Math.round(pos)}%</span><span className="up">Call wall {price(cw!)}</span></div>
            </div>
          )}

          </div>
          <div className="gk-col c3">
          <h4 className="gk-gexh">Gamma exposure <small>(by strike, like Moomoo's Options → Analysis)</small></h4>
          <GexChart d={d} />
          </div>
          <div className="gk-col c2b">

          <h4>Expected move <small>(1 standard deviation from at-the-money IV)</small></h4>
          {d.moves.length ? (
            <table className="gk-moves"><tbody>
              {d.moves.map((m) => (
                <tr key={m.label}><td>{m.label}</td><td>{price(m.low)} – {price(m.high)}</td><td>±{m.pct.toFixed(2)}%</td></tr>
              ))}
            </tbody></table>
          ) : <div className="gk-note">No expiry near these horizons has usable implied volatility.</div>}

          {d.trinity && <h4>Trinity <small>(SPX · SPY · QQQ)</small></h4>}
          {d.trinity && <div className={`gk-trinity ${d.trinity?.agree ? 'agree' : 'split'}`}>
            <div className="gk-chips">
              {d.members.map((m) => (
                <span key={m.symbol} className={m.regime ?? 'na'}>{m.symbol} {m.regime ? (m.regime === 'positive' ? '＋γ' : '－γ') : 'n/a'}</span>
              ))}
            </div>
            <div>{d.trinity?.text}</div>
          </div>}
          </div>
          </div>

          <p className="gk-foot">
            Rechecked every 30 seconds and on every refresh ({new Date(d.updatedAt).toLocaleTimeString()}), not a forecast. Built from open interest and {book?.gammaSource === 'moomoo' ? "Moomoo's own gamma for each contract" : 'gamma estimated from implied volatility'}, assuming dealers are long the calls and short the puts customers hold. The hold rates are a rule of thumb, not measured here. Data: {d.source === 'moomoo' ? 'Moomoo' : d.source === 'schwab' ? 'Schwab' : d.source === 'yahoo' ? 'Yahoo (delayed)' : '—'}.
          </p>
        </>
      )}
      {cardOpen && d && <GatekeeperCardDialog data={d} onClose={() => setCardOpen(false)} />}
    </div>
  );
  return full ? createPortal(content, document.body) : content;
};
