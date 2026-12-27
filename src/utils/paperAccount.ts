// The rules of the paper account, as plain functions: what an order does to cash, positions and history.
import { PaperTradingAccount, Order, Position, OptionContract, ClosedTrade } from '../types';
import { bsPrice, intrinsicValue, yearsToExpiry } from './optionPricing';
import { closeTime } from './marketCalendar';

const DEFAULT_BALANCE = 100000;
let fallbackOrderCounter = 0;

export const createDefaultAccount = (): PaperTradingAccount => ({
  balance: DEFAULT_BALANCE,
  initialBalance: DEFAULT_BALANCE,
  positions: [],
  orders: [],
  options: [],
  closedTrades: [],
  totalValue: DEFAULT_BALANCE,
  pnl: 0,
  pnlPercent: 0,
});

export const generateOrderId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  fallbackOrderCounter += 1;
  return `${Date.now()}-${fallbackOrderCounter}`;
};

export const recalculateAccountTotals = (account: PaperTradingAccount): PaperTradingAccount => {
  const positionsValue = account.positions.reduce(
    (sum, position) => sum + position.currentPrice * position.quantity,
    0
  );
  const optionsValue = account.options.reduce(
    (sum, option) => sum + (option.currentPremium ?? option.premium) * option.quantity * 100,
    0
  );
  const totalValue = account.balance + positionsValue + optionsValue;
  const pnl = totalValue - account.initialBalance;
  const pnlPercent = account.initialBalance > 0 ? (pnl / account.initialBalance) * 100 : 0;

  return {
    ...account,
    totalValue,
    pnl,
    pnlPercent,
  };
};

/**
 * One position per contract: lots of the same underlying, type, strike and expiry are added together. The
 * average price is weighted by contracts, so the P&L covers everything held in that contract.
 */
export const mergeOptionPositions = (list: OptionContract[]): OptionContract[] => {
  const out: OptionContract[] = [];
  for (const o of list) {
    const i = out.findIndex((x) => x.symbol === o.symbol && x.type === o.type && x.expiry === o.expiry && Math.abs(x.strike - o.strike) < 0.0005);
    if (i < 0) {
      out.push({ ...o });
      continue;
    }
    const a = out[i];
    const quantity = a.quantity + o.quantity;
    const newer = (o.quotedAt ?? 0) >= (a.quotedAt ?? 0) ? o : a;
    const opened = [a.openedAt, o.openedAt].filter((t): t is number => typeof t === 'number');
    out[i] = {
      ...a,
      quantity,
      premium: (a.premium * a.quantity + o.premium * o.quantity) / quantity,
      impliedVolatility: o.impliedVolatility ?? a.impliedVolatility,
      currentPremium: newer.currentPremium ?? o.currentPremium ?? a.currentPremium,
      quotedAt: Math.max(a.quotedAt ?? 0, o.quotedAt ?? 0) || undefined,
      openedAt: opened.length ? Math.min(...opened) : undefined,
      takeProfit: a.takeProfit ?? o.takeProfit,
      stopLoss: a.stopLoss ?? o.stopLoss,
    };
  }
  return out;
};

/** A saved account read back, with anything missing filled in (null or unreadable text gives a new account) */
export const parseAccount = (saved: string | null): PaperTradingAccount => {
  try {
    if (!saved) {
      return createDefaultAccount();
    }

    const parsed = JSON.parse(saved) as Partial<PaperTradingAccount>;
    const base = createDefaultAccount();
    const normalized: PaperTradingAccount = {
      ...base,
      ...parsed,
      balance: typeof parsed.balance === 'number' ? parsed.balance : base.balance,
      initialBalance: typeof parsed.initialBalance === 'number' ? parsed.initialBalance : base.initialBalance,
      positions: Array.isArray(parsed.positions) ? parsed.positions : base.positions,
      orders: Array.isArray(parsed.orders) ? parsed.orders : base.orders,
      // earlier versions kept every purchase of a contract as its own row: combine them
      options: Array.isArray(parsed.options) ? mergeOptionPositions(parsed.options) : base.options,
      // accounts saved before the history existed: rebuild it from the closing fills they recorded
      closedTrades: Array.isArray(parsed.closedTrades)
        ? parsed.closedTrades
        : (Array.isArray(parsed.orders) ? parsed.orders : [])
            .filter((o) => o.status === 'filled' && o.realizedPnl !== undefined && o.entryPrice !== undefined)
            .map((o): ClosedTrade => {
              const long = o.option ? true : o.side === 'sell';
              return {
                id: o.id,
                symbol: o.symbol,
                kind: o.option ? 'option' : 'stock',
                side: long ? 'long' : 'short',
                quantity: o.quantity,
                entryPrice: o.entryPrice!,
                exitPrice: o.price,
                pnl: o.realizedPnl!,
                pnlPct: o.entryPrice! > 0 ? ((o.price - o.entryPrice!) / o.entryPrice!) * 100 * (long ? 1 : -1) : null,
                closedAt: o.timestamp,
                option: o.option,
              };
            }),
    };

    return recalculateAccountTotals(normalized);
  } catch (error) {
    console.warn('Failed to load saved paper trading account. Using defaults.', error);
    return createDefaultAccount();
  }
};

/** One option contract, however many of it are held */
export const optionKey = (o: Pick<OptionContract, 'symbol' | 'expiry' | 'strike' | 'type'>): string => `${o.symbol}|${o.expiry}|${o.strike}|${o.type}`;

/**
 * Cash free to open something new. Selling short puts the sale money in the balance, but it has to stay there to buy the shares
 * back, and the short itself must be backed by an equal amount of your own cash: so twice the short's value is set aside.
 */
export const availableCash = (a: Pick<PaperTradingAccount, 'balance' | 'positions'>): number =>
  a.balance - 2 * a.positions.reduce((s, p) => s + (p.quantity < 0 ? -p.quantity * p.currentPrice : 0), 0);

/** Signed positions: quantity > 0 is long, < 0 is a short. Selling beyond what you own opens or extends a short. */
export const executeOrder = (prev: PaperTradingAccount, order: Order): { nextAccount: PaperTradingAccount; error?: string } => {
  const value = order.quantity * order.price;
  const delta = order.side === 'buy' ? order.quantity : -order.quantity;
  const existing = prev.positions.find((p) => p.symbol === order.symbol);
  const held = existing?.quantity ?? 0;
  const newQty = held + delta;

  // closing against an existing position locks in profit; record it on the fill (for P&L cards)
  let entryPrice: number | undefined;
  let realizedPnl: number | undefined;
  if (existing && Math.sign(held) !== Math.sign(delta)) {
    const closed = Math.min(Math.abs(held), order.quantity);
    entryPrice = existing.avgPrice;
    realizedPnl = (order.price - existing.avgPrice) * closed * Math.sign(held);
  }

  const priced = (p: Position): Position => {
    const pnl = (order.price - p.avgPrice) * p.quantity;
    return { ...p, currentPrice: order.price, pnl, pnlPercent: p.avgPrice > 0 ? ((order.price - p.avgPrice) / p.avgPrice) * 100 * Math.sign(p.quantity) : 0 };
  };
  let positions: Position[];
  if (newQty === 0) {
    positions = prev.positions.filter((p) => p.symbol !== order.symbol);
  } else if (!existing) {
    positions = [...prev.positions, { symbol: order.symbol, quantity: newQty, avgPrice: order.price, currentPrice: order.price, pnl: 0, pnlPercent: 0, openedAt: order.timestamp }];
  } else {
    const sameDirection = Math.sign(held) === Math.sign(delta);
    const crossed = Math.sign(newQty) !== Math.sign(held);
    const avgPrice = sameDirection
      ? (existing.avgPrice * Math.abs(held) + order.price * order.quantity) / Math.abs(newQty)
      : crossed
        ? order.price
        : existing.avgPrice;
    positions = prev.positions.map((p) =>
      p.symbol === order.symbol ? priced({ ...p, quantity: newQty, avgPrice, openedAt: crossed ? order.timestamp : p.openedAt ?? order.timestamp }) : p
    );
  }
  const balance = prev.balance - delta * order.price;

  // Anything that opens or grows a position must be paid for. Closing (selling what you own, buying back a short) is always
  // allowed: a stop loss on a losing short must never be refused for lack of cash.
  const opens = Math.abs(newQty) > Math.abs(held) || (held !== 0 && newQty !== 0 && Math.sign(newQty) !== Math.sign(held));
  if (opens && availableCash({ balance, positions }) < -0.005) {
    return { nextAccount: prev, error: order.side === 'buy' ? `Not enough available cash for $${value.toFixed(2)}` : 'Not enough available cash to back a short that size' };
  }

  const nextAccount = recalculateAccountTotals({
    ...prev,
    balance,
    positions,
    orders: [...prev.orders, { ...order, status: 'filled' as const, entryPrice, realizedPnl }],
    closedTrades:
      realizedPnl !== undefined && entryPrice !== undefined && existing
        ? [
            ...prev.closedTrades,
            {
              id: order.id,
              symbol: order.symbol,
              kind: 'stock' as const,
              side: held > 0 ? ('long' as const) : ('short' as const),
              quantity: Math.min(Math.abs(held), order.quantity),
              entryPrice,
              exitPrice: order.price,
              pnl: realizedPnl,
              pnlPct: entryPrice > 0 ? ((order.price - entryPrice) / entryPrice) * 100 * Math.sign(held) : null,
              openedAt: existing.openedAt,
              closedAt: order.timestamp,
            },
          ]
        : prev.closedTrades,
  });
  return { nextAccount };
};

/** Resting limit orders for a symbol that a price reaches: filled at the limit or better, or cancelled if no longer affordable */
export const fillLimits = (account: PaperTradingAccount, symbol: string, price: number, now = Date.now()): { next: PaperTradingAccount; filled: Order[]; refused: Order[] } => {
  const due = account.orders.filter((o) => o.status === 'pending' && o.type === 'limit' && o.symbol === symbol && (o.side === 'buy' ? price <= o.price : price >= o.price));
  let next = account;
  const filled: Order[] = [];
  const refused: Order[] = [];
  for (const order of due) {
    const fill: Order = { ...order, price, limitPrice: order.price, placedAt: order.timestamp, timestamp: now };
    const result = executeOrder({ ...next, orders: next.orders.filter((o) => o.id !== order.id) }, fill);
    if (result.error) {
      next = { ...next, orders: next.orders.map((o) => (o.id === order.id ? { ...o, status: 'cancelled' as const } : o)) };
      refused.push(order);
    } else {
      next = result.nextAccount;
      filled.push(fill);
    }
  }
  return { next, filled, refused };
};

/** New prices for a symbol: its position, and the model value of options on it that have no fresh real quote */
export const applyPrice = (account: PaperTradingAccount, symbol: string, price: number, now = Date.now()): PaperTradingAccount => {
  let changed = false;
  const positions = account.positions.map((p) => {
    if (p.symbol !== symbol || p.currentPrice === price) return p;
    changed = true;
    return { ...p, currentPrice: price, pnl: (price - p.avgPrice) * p.quantity, pnlPercent: ((price - p.avgPrice) / p.avgPrice) * 100 * Math.sign(p.quantity || 1) };
  });
  const options = account.options.map((o) => {
    // an expired contract waits for its settlement: prices after the bell no longer matter to it
    if (o.symbol !== symbol || (o.impliedVolatility ?? 0) < 0.05 || (o.quotedAt && now - o.quotedAt < 30_000) || now >= closeTime(o.expiry)) return o;
    const currentPremium = bsPrice(o.type, price, o.strike, o.impliedVolatility ?? 0, yearsToExpiry(o.expiry, now));
    if (o.currentPremium !== undefined && Math.abs(currentPremium - o.currentPremium) < 1e-6) return o;
    changed = true;
    return { ...o, currentPremium };
  });
  return changed ? recalculateAccountTotals({ ...account, positions, options }) : account;
};

/** Contracts of a held option leave the account at a price per share: a sale, or the cash settlement at expiry */
export const closeOption = (prev: PaperTradingAccount, index: number, quantity: number, premium: number, at: number, reason?: 'expired'): PaperTradingAccount => {
  const held = prev.options[index];
  const option = { type: held.type, strike: held.strike, expiry: held.expiry };
  const pnl = (premium - held.premium) * quantity * 100;
  const id = generateOrderId();
  const remaining = held.quantity - quantity;
  return recalculateAccountTotals({
    ...prev,
    balance: prev.balance + premium * quantity * 100,
    orders: [
      ...prev.orders,
      { id, symbol: held.symbol, type: 'market' as const, side: 'sell' as const, quantity, price: premium, status: 'filled' as const, timestamp: at, entryPrice: held.premium, realizedPnl: pnl, option, ...(reason ? { note: 'expired' as const } : {}) },
    ],
    closedTrades: [
      ...prev.closedTrades,
      { id, symbol: held.symbol, kind: 'option' as const, side: 'long' as const, quantity, entryPrice: held.premium, exitPrice: premium, pnl, pnlPct: held.premium > 0 ? ((premium - held.premium) / held.premium) * 100 : null, openedAt: held.openedAt, closedAt: at, option },
    ],
    options: remaining > 0 ? prev.options.map((o, i) => (i === index ? { ...o, quantity: remaining } : o)) : prev.options.filter((_, i) => i !== index),
  });
};

/** Held contracts whose expiry date's closing bell has rung */
export const expiredOptions = (account: PaperTradingAccount, now = Date.now()): OptionContract[] => account.options.filter((o) => now >= closeTime(o.expiry));

/**
 * Settles every expired contract on a symbol and expiry against the stock's closing price that day: in the money pays the
 * difference in cash, out of the money expires worthless. (A real account would hand you shares for a stock option.)
 */
export const settleExpired = (account: PaperTradingAccount, symbol: string, expiry: string, close: number): PaperTradingAccount => {
  let next = account;
  for (let i = next.options.length - 1; i >= 0; i--) {
    const o = next.options[i];
    if (o.symbol === symbol && o.expiry === expiry) next = closeOption(next, i, o.quantity, Math.round(intrinsicValue(o.type, close, o.strike) * 100) / 100, closeTime(expiry), 'expired');
  }
  return next;
};
