import type { BtParams, BtTrade, btStats } from '../utils/backtest';
import { supabase } from './supabase';

export type BtStats = ReturnType<typeof btStats>;
export interface BtRun { id: string; created_at: string; symbols: string; params: BtParams; stats: BtStats & { failed?: number } }

const COLS = 'id,created_at,symbols,params,stats';
const fail = (e: { message: string }) => new Error(e.message);
// JSON has no infinity: a run without a losing trade comes back as null
const fix = (r: BtRun): BtRun => ({ ...r, stats: { ...r.stats, profitFactor: r.stats.profitFactor ?? Infinity } });

export const saveRun = async (symbols: string, params: BtParams, stats: BtRun['stats'], trades: BtTrade[]): Promise<BtRun> => {
  const { data, error } = await supabase.from('backtest_runs').insert({ symbols, params, stats, trades }).select(COLS).single();
  if (error) throw fail(error);
  return fix(data as BtRun);
};
export const listRuns = async (): Promise<BtRun[]> => {
  const { data, error } = await supabase.from('backtest_runs').select(COLS).order('created_at', { ascending: false }).limit(100);
  if (error) throw fail(error);
  return (data as BtRun[]).map(fix);
};
export const loadTrades = async (id: string): Promise<BtTrade[]> => {
  const { data, error } = await supabase.from('backtest_runs').select('trades').eq('id', id).single();
  if (error) throw fail(error);
  return data.trades as BtTrade[];
};
export const deleteRun = async (id: string) => {
  const { error } = await supabase.from('backtest_runs').delete().eq('id', id);
  if (error) throw fail(error);
};
