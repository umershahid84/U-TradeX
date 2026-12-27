import { useState, useEffect, useCallback, useRef } from 'react';
import { PaperTradingAccount, Order, OptionContract } from '../types';
import {
  applyPrice, availableCash, closeOption, createDefaultAccount, executeOrder, fillLimits, generateOrderId, mergeOptionPositions, optionKey, parseAccount, recalculateAccountTotals, settleExpired,
} from '../utils/paperAccount';

export const ACCOUNT_KEY = 'paperTradingAccount';
const PRICE_SAVE_MS = 5000;

const readSaved = (): string | null => {
  try {
    return localStorage.getItem(ACCOUNT_KEY);
  } catch {
    return null;
  }
};

/**
 * The paper account. `rev` counts trades (not price changes): when the app is open in two tabs, the tab with the newer trade
 * wins and the other one takes it over, so an old tab can never write over a trade.
 */
export const usePaperTrading = () => {
  const [account, setAccount] = useState<PaperTradingAccount>(() => parseAccount(readSaved()));
  const ref = useRef(account);
  const savedAt = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    savedAt.current = Date.now();
    try {
      const other = JSON.parse(readSaved() ?? '{}') as Partial<PaperTradingAccount>;
      if ((other.rev ?? 0) > (ref.current.rev ?? 0)) return;
    } catch {
      /* unreadable: replace it */
    }
    try {
      localStorage.setItem(ACCOUNT_KEY, JSON.stringify(ref.current));
    } catch (error) {
      console.warn('Failed to persist paper trading account', error);
    }
  }, []);

  /** Every change goes through here, on the newest account, so two changes in the same moment cannot undo each other */
  const commit = useCallback((next: PaperTradingAccount, trade: boolean) => {
    if (next === ref.current) return;
    ref.current = trade ? { ...next, rev: (ref.current.rev ?? 0) + 1 } : next;
    setAccount(ref.current);
    // trades are saved at once; price changes a few seconds apart
    if (trade) save();
    else if (!saveTimer.current) saveTimer.current = setTimeout(save, Math.max(0, PRICE_SAVE_MS - (Date.now() - savedAt.current)));
  }, [save]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ACCOUNT_KEY || !e.newValue) return;
      const other = parseAccount(e.newValue);
      if ((other.rev ?? 0) > (ref.current.rev ?? 0)) {
        ref.current = other;
        setAccount(other);
      }
    };
    const onHide = () => save();
    window.addEventListener('storage', onStorage);
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pagehide', onHide);
      if (saveTimer.current) save();
    };
  }, [save]);

  const clearClosedTrades = useCallback(() => commit({ ...ref.current, closedTrades: [] }, true), [commit]);
  const resetAccount = useCallback(() => commit(createDefaultAccount(), true), [commit]);

  /** Places an order; false when it was refused (the reason is shown). A market order fills at once, a limit order waits. */
  const placeOrder = useCallback((order: Omit<Order, 'id' | 'status' | 'timestamp'>): boolean => {
    if (!Number.isFinite(order.quantity) || order.quantity <= 0) {
      alert('Quantity must be a positive number');
      return false;
    }
    if (!Number.isFinite(order.price) || order.price <= 0) {
      alert('There is no price yet: wait a moment and try again');
      return false;
    }
    const newOrder: Order = { ...order, id: generateOrderId(), status: 'pending', timestamp: Date.now() };
    if (newOrder.type === 'market') {
      const result = executeOrder(ref.current, newOrder);
      if (result.error) {
        alert(result.error);
        return false;
      }
      commit(result.nextAccount, true);
    } else {
      commit({ ...ref.current, orders: [...ref.current.orders, newOrder] }, true);
    }
    return true;
  }, [commit]);

  const cancelOrder = useCallback((orderId: string) => {
    commit({ ...ref.current, orders: ref.current.orders.map((o) => (o.id === orderId && o.status === 'pending' ? { ...o, status: 'cancelled' as const } : o)) }, true);
  }, [commit]);

  const updatePositionPrices = useCallback((symbol: string, price: number) => commit(applyPrice(ref.current, symbol, price), false), [commit]);

  // Real option marks (from the quote feed) replace the model estimate for the contracts they match
  const setOptionPremiums = useCallback((updates: { key: string; mark: number }[]) => {
    const by = new Map(updates.filter((u) => u.mark > 0).map((u) => [u.key, u.mark]));
    if (!ref.current.options.some((o) => by.has(optionKey(o)))) return;
    commit(
      recalculateAccountTotals({
        ...ref.current,
        options: ref.current.options.map((o) => (by.has(optionKey(o)) ? { ...o, currentPremium: by.get(optionKey(o)), quotedAt: Date.now() } : o)),
      }),
      false
    );
  }, [commit]);

  const buyOption = useCallback((option: OptionContract): boolean => {
    if (!Number.isFinite(option.quantity) || option.quantity < 1) {
      alert('Option quantity must be a positive number');
      return false;
    }
    if (!Number.isFinite(option.premium) || option.premium <= 0) {
      alert('This contract has no price right now');
      return false;
    }
    const cost = option.premium * option.quantity * 100;
    const prev = ref.current;
    if (cost > availableCash(prev)) {
      alert(`Not enough available cash for $${cost.toFixed(2)}`);
      return false;
    }
    const now = Date.now();
    // buying more of a contract you already hold adds to that position and averages the price
    commit(
      recalculateAccountTotals({
        ...prev,
        balance: prev.balance - cost,
        orders: [
          ...prev.orders,
          { id: generateOrderId(), symbol: option.symbol, type: 'market', side: 'buy', quantity: option.quantity, price: option.premium, status: 'filled', timestamp: now, option: { type: option.type, strike: option.strike, expiry: option.expiry } },
        ],
        options: mergeOptionPositions([...prev.options, { ...option, openedAt: now }]),
      }),
      true
    );
    return true;
  }, [commit]);

  /** Fills the limit orders a price reaches; returns them so the caller can arm their take-profit / stop-loss */
  const fillPendingOrders = useCallback((symbol: string, price: number): { filled: Order[]; refused: Order[] } => {
    const { next, filled, refused } = fillLimits(ref.current, symbol, price);
    if (filled.length || refused.length) commit(next, true);
    return { filled, refused };
  }, [commit]);

  // Sell (close) some or all contracts of a held option at its current value
  const sellOption = useCallback((index: number, quantity: number) => {
    const held = ref.current.options[index];
    if (!held) {
      alert('That option position no longer exists');
      return;
    }
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > held.quantity) {
      alert(`Enter a quantity between 1 and ${held.quantity}`);
      return;
    }
    commit(closeOption(ref.current, index, quantity, held.currentPremium ?? held.premium, Date.now()), true);
  }, [commit]);

  /** Sell every contract of one option by its key (used by its take-profit / stop-loss); false if it is no longer held */
  const sellOptionByKey = useCallback((key: string, premium: number): boolean => {
    const i = ref.current.options.findIndex((o) => optionKey(o) === key);
    if (i < 0) return false;
    commit(closeOption(ref.current, i, ref.current.options[i].quantity, premium, Date.now()), true);
    return true;
  }, [commit]);

  /** Take-profit / stop-loss for an option, as prices of the contract itself */
  const setOptionLevels = useCallback((key: string, takeProfit?: number, stopLoss?: number) => {
    commit({ ...ref.current, options: ref.current.options.map((o) => (optionKey(o) === key ? { ...o, takeProfit, stopLoss } : o)) }, true);
  }, [commit]);

  const settleOptions = useCallback((symbol: string, expiry: string, close: number) => commit(settleExpired(ref.current, symbol, expiry, close), true), [commit]);

  /** Shares held right now (negative for a short), without waiting for the next render */
  const heldQuantity = useCallback((symbol: string): number => ref.current.positions.find((p) => p.symbol === symbol)?.quantity ?? 0, []);

  return {
    account,
    available: Math.max(0, availableCash(account)),
    placeOrder,
    cancelOrder,
    resetAccount,
    updatePositionPrices,
    buyOption,
    sellOption,
    sellOptionByKey,
    setOptionLevels,
    setOptionPremiums,
    settleOptions,
    clearClosedTrades,
    fillPendingOrders,
    heldQuantity,
  };
};
