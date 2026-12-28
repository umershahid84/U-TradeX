import { TickerLogo } from './TickerLogo';
import { nameOf } from '../utils/symbolInfo';
import React, { useState } from 'react';
import { BuyMenu, ExitMenu, SellMenu } from './RowMenus';
import { PnLCardDialog } from './PnLCardDialog';
import { TradeStats } from './TradeStats';
import { PnLCardData } from '../utils/pnlCard';
import { optionKey } from '../utils/paperAccount';
import { closedTradeCard, dayCard, optionCard, orderCard, positionCard } from '../utils/pnlCardData';
import { PaperTradingAccount, Order, OptionContract } from '../types';
import { RANGES, RangeId, fmtDateTime, inRange } from '../utils/dateRange';
import './PositionsStrip.css';

interface PositionsStripProps {
  account: PaperTradingAccount;
  open: boolean;
  onToggle: () => void;
  onSelectSymbol: (symbol: string) => void;
  onClosePosition: (symbol: string, quantity: number, price: number) => void;
  onCancelOrder: (id: string) => void;
  onSellOption: (index: number, quantity: number) => void;
  /** Take-profit / stop-loss of an option contract */
  onOptionLevels: (key: string, takeProfit?: number, stopLoss?: number) => void;
  /** Buy more shares of a position at the current price */
  onBuyMore: (symbol: string, quantity: number, price: number) => void;
  /** Buy more contracts of a held option at its current price */
  onBuyOption: (option: OptionContract) => void;
  onClearHistory: () => void;
  /** A screen of its own (phones): always open, each row a card with large buttons */
  page?: boolean;
}

type Tab = 'positions' | 'options' | 'closed' | 'stats' | 'orders';

const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const signedMoney = (n: number) => `${n >= 0 ? '+' : '-'}${money(Math.abs(n))}`;
const pct = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;

/** Collapsible table of open positions, option contracts and orders along the bottom of the chart */
export const PositionsStrip: React.FC<PositionsStripProps> = ({
  account, open: opened, onToggle, onSelectSymbol, onClosePosition, onCancelOrder, onSellOption, onOptionLevels, onBuyMore, onBuyOption, onClearHistory, page = false,
}) => {
  const open = opened || page;
  const [tab, setTab] = useState<Tab>('positions');
  const [card, setCard] = useState<PnLCardData | null>(null);
  // phones ask before closing a whole position; what is asked about is looked up again on every price, so the box stays live
  const [asking, setAsking] = useState<{ kind: 'stock' | 'option'; key: string; at: number } | null>(null);
  // Orders and Closed can be narrowed to today, this week, month, six months or year (New York calendar)
  const [range, setRange] = useState<RangeId>('all');

  const optionRows = account.options.map((o) => {
    const cost = o.premium * o.quantity * 100;
    const value = (o.currentPremium ?? o.premium) * o.quantity * 100;
    return { o, cost, value, pnl: value - cost };
  });
  const history = account.closedTrades.filter((t) => inRange(t.closedAt, range)).sort((a, b) => b.closedAt - a.closedAt);
  const historyPnl = history.reduce((sum, t) => sum + t.pnl, 0);
  const historyWins = history.filter((t) => t.pnl > 0).length;
  const allOrders: Order[] = [...account.orders].sort((a, b) => b.timestamp - a.timestamp);
  const orders = allOrders.filter((o) => inRange(o.timestamp, range));
  const rangeBar = (shown: number, total: number) => (
    <div className="ps-range" role="tablist" aria-label="Period">
      {RANGES.map((r) => (
        <button key={r.id} type="button" role="tab" aria-selected={range === r.id} title={r.title} className={range === r.id ? 'active' : ''} onClick={() => setRange(r.id)}>
          {r.label}
        </button>
      ))}
      <span>{shown} of {total} · New York time</span>
    </div>
  );
  const pending = allOrders.filter((o) => o.status === 'pending').length;
  const stockPnl = account.positions.reduce((s, p) => s + p.pnl, 0);
  const optionPnl = optionRows.reduce((s, r) => s + r.pnl, 0);

  const ask = (() => {
    if (!asking) return null;
    if (asking.kind === 'stock') {
      const p = account.positions.find((x) => x.symbol === asking.key);
      if (!p) return null;
      const n = Math.abs(p.quantity), verb = p.quantity < 0 ? 'Cover' : 'Sell';
      return { verb, what: `${n} ${p.symbol} share${n === 1 ? '' : 's'}`, price: p.currentPrice, pnl: p.pnl, go: () => onClosePosition(p.symbol, p.quantity, p.currentPrice) };
    }
    const i = optionRows.findIndex((x) => optionKey(x.o) === asking.key);
    if (i < 0) return null;
    const { o, pnl } = optionRows[i];
    return { verb: 'Sell', what: `${o.quantity} ${o.symbol} $${o.strike} ${o.type.toUpperCase()} contract${o.quantity === 1 ? '' : 's'}`, price: o.currentPremium ?? o.premium, pnl, go: () => onSellOption(i, o.quantity) };
  })();

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'positions', label: 'Positions', count: account.positions.length },
    { id: 'options', label: 'Options', count: account.options.length },
    { id: 'closed', label: 'Closed', count: account.closedTrades.length },
    { id: 'stats', label: 'Stats', count: account.closedTrades.length },
    { id: 'orders', label: 'Orders', count: account.orders.length },
  ];

  return (
    <section className={`positions-strip ${open ? 'open' : ''} ${page ? 'ps-page' : ''}`}>
      <div className="ps-bar">
        <button type="button" className="ps-toggle" onClick={page ? undefined : onToggle} aria-expanded={open}>
          {!page && <span className="ps-caret">{open ? '▾' : '▸'}</span>}
          {open ? (
            <span className="ps-tabs" onClick={(e) => e.stopPropagation()}>
              {tabs.map((t) => (
                <span
                  key={t.id}
                  role="tab"
                  className={tab === t.id ? 'active' : ''}
                  onClick={() => setTab(t.id)}
                >
                  {t.label} <b>{t.count}</b>
                </span>
              ))}
            </span>
          ) : (
            <span className="ps-summary">
              Positions <b>{account.positions.length}</b>
              {account.positions.length > 0 && <em className={stockPnl >= 0 ? 'up' : 'down'}> {signedMoney(stockPnl)}</em>}
              <i>·</i> Options <b>{account.options.length}</b>
              {account.options.length > 0 && <em className={optionPnl >= 0 ? 'up' : 'down'}> {signedMoney(optionPnl)}</em>}
              <i>·</i> Orders <b>{account.orders.length}</b>
              {pending > 0 && <em className="pending"> {pending} pending</em>}
            </span>
          )}
        </button>
        <button type="button" className="ps-daily" onClick={() => setCard(dayCard(account))} title="Shareable card with today's P&L">
          📊 Daily P&amp;L card
        </button>
      </div>
      {ask && (
        <div className="ps-ask-back" onClick={() => setAsking(null)}>
          <div className="ps-ask" role="alertdialog" aria-modal="true" aria-label={`${ask.verb} ${ask.what}?`} onClick={(e) => e.stopPropagation()}>
            <h3>{ask.verb} {ask.what}?</h3>
            <p>At about <b>{money(ask.price)}</b>, for a {ask.pnl >= 0 ? 'profit' : 'loss'} of <b className={ask.pnl >= 0 ? 'up' : 'down'}>{money(Math.abs(ask.pnl))}</b>.</p>
            <div>
              <button type="button" autoFocus onClick={() => setAsking(null)}>Keep it</button>
              <button type="button" className="go" onClick={() => {
                // the second tap of a double tap is not an answer
                if (Date.now() - (asking?.at ?? 0) < 500) return;
                setAsking(null);
                ask.go();
              }}>{ask.verb} all</button>
            </div>
          </div>
        </div>
      )}
      {card && <PnLCardDialog data={card} onClose={() => setCard(null)} />}

      {open && (
        <div className={`ps-body ${tab === 'stats' ? 'tall' : ''}`}>
          {tab === 'positions' && (
            account.positions.length === 0 ? (
              <div className="ps-empty">No open positions. Place a trade to see it here.</div>
            ) : (
              <table className="ps-table">
                <thead>
                  <tr><th>Symbol</th><th>Qty</th><th>Avg price</th><th>Current price</th><th>P&amp;L</th><th>%</th><th /></tr>
                </thead>
                <tbody>
                  {account.positions.map((p) => (
                    <tr key={p.symbol}>
                      <td><button type="button" className="ps-link ps-link-logo" title={nameOf(p.symbol) || undefined} onClick={() => onSelectSymbol(p.symbol)}><TickerLogo symbol={p.symbol} size={18} />{p.symbol}</button></td>
                      <td data-l="Qty">{p.quantity}</td>
                      <td data-l="Avg price">{money(p.avgPrice)}</td>
                      <td data-l="Current price">{money(p.currentPrice)}</td>
                      <td data-l="P&amp;L" className={p.pnl >= 0 ? 'up' : 'down'}>{signedMoney(p.pnl)}</td>
                      <td data-l="%" className={p.pnl >= 0 ? 'up' : 'down'}>{pct(p.pnlPercent)}</td>
                      <td data-actions="">
                        <button type="button" className="ps-action" title="P&L card to download or share" onClick={() => setCard(positionCard(p))}>📤<span className="ps-word"> P&amp;L card</span></button>{' '}
                        {Math.abs(p.quantity) > 1 && (
                          <><SellMenu label={p.quantity < 0 ? 'Cover' : 'Sell'} quantity={Math.abs(p.quantity)} onSell={(q) => onClosePosition(p.symbol, p.quantity < 0 ? -q : q, p.currentPrice)} />{' '}</>
                        )}
                        <button type="button" className="ps-action" title={p.quantity < 0 ? 'Buy back the whole short at the current price' : 'Sell the whole position at the current price'} onClick={() => (page ? setAsking({ kind: 'stock', key: p.symbol, at: Date.now() }) : onClosePosition(p.symbol, p.quantity, p.currentPrice))}>
                          {p.quantity < 0 ? 'Cover all' : 'Sell all'}
                        </button>
                        {p.quantity > 0 && <>{' '}<BuyMenu quantity={p.quantity} price={p.currentPrice} unit={1} onBuy={(q) => onBuyMore(p.symbol, q, p.currentPrice)} /></>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}

          {tab === 'options' && (
            optionRows.length === 0 ? (
              <div className="ps-empty">No option contracts. Buy one from the Options tab.</div>
            ) : (
              <table className="ps-table">
                <thead>
                  <tr><th>Contract</th><th>Expiry</th><th>Qty</th><th>Avg price</th><th>Current price</th><th>Paid</th><th>Est. value</th><th>P&amp;L</th><th /></tr>
                </thead>
                <tbody>
                  {optionRows.map(({ o, cost, value, pnl }, i) => (
                    <tr key={i}>
                      <td>
                        <button type="button" className="ps-link" onClick={() => onSelectSymbol(o.symbol)}>{o.symbol}</button>{' '}
                        ${o.strike} <span className={`ps-type ${o.type}`}>{o.type.toUpperCase()}</span>
                      </td>
                      <td data-l="Expiry">{o.expiry}</td>
                      <td data-l="Qty">{o.quantity}</td>
                      <td data-l="Avg price">{money(o.premium)}</td>
                      <td data-l="Current price">{money(o.currentPremium ?? o.premium)}</td>
                      <td data-l="Paid">{money(cost)}</td>
                      <td data-l="Est. value">{money(value)}</td>
                      <td data-l="P&amp;L" className={pnl >= 0 ? 'up' : 'down'}>
                        {signedMoney(pnl)} <small>({pct(cost > 0 ? (pnl / cost) * 100 : 0)})</small>
                      </td>
                      <td data-actions="" className="ps-sell-cell">
                        <button type="button" className="ps-action" title="P&L card to download or share" onClick={() => setCard(optionCard(o))}>📤<span className="ps-word"> P&amp;L card</span></button>{' '}
                        {o.quantity > 1 && <><SellMenu quantity={o.quantity} onSell={(q) => onSellOption(i, q)} />{' '}</>}
                        <button type="button" className="ps-action" title={`Sell ${o.quantity > 1 ? 'all ' + o.quantity + ' contracts' : 'the contract'} at the estimated value`} onClick={() => (page ? setAsking({ kind: 'option', key: optionKey(o), at: Date.now() }) : onSellOption(i, o.quantity))}>
                          Sell{o.quantity > 1 ? ' all' : ''}
                        </button>{' '}
                        <ExitMenu price={o.currentPremium ?? o.premium} paid={o.premium} takeProfit={o.takeProfit} stopLoss={o.stopLoss} onSet={(tp, sl) => onOptionLevels(optionKey(o), tp, sl)} />{' '}
                        <BuyMenu
                          quantity={o.quantity}
                          price={o.currentPremium ?? o.premium}
                          unit={100}
                          onBuy={(q) => onBuyOption({ ...o, quantity: q, premium: o.currentPremium ?? o.premium, currentPremium: o.currentPremium ?? o.premium })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}

          {tab === 'stats' && <TradeStats trades={account.closedTrades} openPositions={account.positions.length + account.options.length} onCard={setCard} />}

          {tab === 'closed' && (
            account.closedTrades.length === 0 ? (
              <div className="ps-empty">No closed positions yet. When you close a trade it is recorded here, with a P&amp;L card you can share.</div>
            ) : (
              <>
                {rangeBar(history.length, account.closedTrades.length)}
                <div className="ps-stats">
                  <span>Realized <b className={historyPnl >= 0 ? 'up' : 'down'}>{signedMoney(historyPnl)}</b></span>
                  <span>Win rate <b>{history.length ? `${Math.round((historyWins / history.length) * 100)}%` : '—'}</b> ({historyWins}/{history.length})</span>
                  <button type="button" className="ps-action" onClick={() => { if (window.confirm('Clear the closed-position history? This cannot be undone.')) onClearHistory(); }}>Clear history</button>
                </div>
                {history.length === 0 ? (
                  <div className="ps-empty">No closed trades in this period.</div>
                ) : (
                  <table className="ps-table">
                    <thead>
                      <tr><th>Symbol</th><th>Side</th><th>Qty</th><th>Bought / opened</th><th>Sold / closed</th><th>Avg price</th><th>Closed price</th><th>Realized P&amp;L</th><th>%</th><th /></tr>
                    </thead>
                    <tbody>
                      {history.map((t) => (
                        <tr key={t.id}>
                          <td>
                            <button type="button" className="ps-link" onClick={() => onSelectSymbol(t.symbol)}>{t.symbol}</button>
                            {t.option ? ` ${t.option.type.toUpperCase()} $${t.option.strike}` : ''}
                          </td>
                          <td data-l="Side" className={t.side === 'long' ? 'up' : 'down'}>{t.side.toUpperCase()}</td>
                          <td data-l="Qty">{t.quantity}</td>
                          <td data-l="Bought / opened" className="ps-when">{t.openedAt ? fmtDateTime(t.openedAt) : '—'}</td>
                          <td data-l="Sold / closed" className="ps-when">{fmtDateTime(t.closedAt)}</td>
                          <td data-l="Avg price">{money(t.entryPrice)}</td>
                          <td data-l="Closed price">{money(t.exitPrice)}</td>
                          <td data-l="Realized P&amp;L" className={t.pnl >= 0 ? 'up' : 'down'}>{signedMoney(t.pnl)}</td>
                          <td data-l="%" className={t.pnl >= 0 ? 'up' : 'down'}>{t.pnlPct === null ? '—' : pct(t.pnlPct)}</td>
                          <td data-actions=""><button type="button" className="ps-action" title="P&L card to download or share" onClick={() => setCard(closedTradeCard(t))}>📤<span className="ps-word"> P&amp;L card</span></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )
          )}

          {tab === 'orders' && (
            allOrders.length === 0 ? (
              <div className="ps-empty">No orders yet.</div>
            ) : (
              <>
                {rangeBar(orders.length, allOrders.length)}
                {orders.length === 0 ? (
                  <div className="ps-empty">No orders in this period.</div>
                ) : (
                  <table className="ps-table">
                    <thead>
                      <tr><th>Date &amp; time (ET)</th><th>Symbol</th><th>Side</th><th>Type</th><th>Qty</th><th>Price</th><th>Status</th><th /></tr>
                    </thead>
                    <tbody>
                      {orders.map((o) => (
                        <tr key={o.id}>
                          <td className="ps-when">{fmtDateTime(o.timestamp)}</td>
                          <td data-l="Symbol"><button type="button" className="ps-link" onClick={() => onSelectSymbol(o.symbol)}>{o.symbol}</button>{o.option ? ` ${o.option.type.toUpperCase()} $${o.option.strike}` : ''}</td>
                          <td data-l="Side" className={o.side === 'buy' ? 'up' : 'down'}>{o.side.toUpperCase()}</td>
                          <td data-l="Type">{o.note === 'expired' ? 'expired' : o.type}</td>
                          <td data-l="Qty">{o.quantity}</td>
                          <td data-l="Price">{money(o.price)}</td>
                          <td data-l="Status"><span className={`ps-status ${o.status}`}>{o.status}</span></td>
                          <td data-actions="">
                            {orderCard(o, account.positions, account.orders) && (
                              <button type="button" className="ps-action" title="P&L card to download or share" onClick={() => setCard(orderCard(o, account.positions, account.orders))}>📤<span className="ps-word"> P&amp;L card</span></button>
                            )}{' '}
                            {o.status === 'pending' && (
                              <button type="button" className="ps-action" onClick={() => onCancelOrder(o.id)}>Cancel</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )
          )}
        </div>
      )}
    </section>
  );
};
