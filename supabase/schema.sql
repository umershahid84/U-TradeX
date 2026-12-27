-- U-TradeX accounts. Run once in Supabase: SQL Editor > New query > paste all of this > Run. Running it again is safe.
-- Every table has row-level security: a signed-in user can only ever reach their own rows.
-- No broker keys or logins are stored here: they stay on each user's own computer.

-- ---- the paper account, watchlist, indicators, layouts and settings: one row for each saved item -------------------------------
create table if not exists public.user_state (
  user_id    uuid        not null references auth.users (id) on delete cascade,
  key        text        not null check (length(key) between 1 and 80),
  value      text        not null check (octet_length(value) <= 2000000),
  rev        bigint      not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.user_state enable row level security;
revoke all on public.user_state from anon, authenticated;
grant select on public.user_state to authenticated;
drop policy if exists "own state" on public.user_state;
create policy "own state" on public.user_state for select to authenticated using (user_id = (select auth.uid()));

-- Saves one item if nobody saved it since the caller last read it (p_base_rev; 0 = "I believe it is new").
-- Returns the new rev, or ok = false when another device got there first. This is the only way to write.
create or replace function public.save_state(p_key text, p_value text, p_base_rev bigint)
returns table (ok boolean, new_rev bigint)
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  r  bigint;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_base_rev = 0 then
    if (select count(*) from public.user_state s where s.user_id = me) >= 200 then raise exception 'too many saved items'; end if;
    insert into public.user_state (user_id, key, value) values (me, p_key, p_value)
      on conflict (user_id, key) do nothing returning rev into r;
  else
    update public.user_state s set value = p_value, rev = s.rev + 1, updated_at = now()
      where s.user_id = me and s.key = p_key and s.rev = p_base_rev returning s.rev into r;
  end if;
  return query select r is not null, coalesce(r, 0::bigint);
end $$;
revoke all on function public.save_state(text, text, bigint) from public, anon;
grant execute on function public.save_state(text, text, bigint) to authenticated;

-- ---- each user's own backtest results (settings, summary and trades; never candles) ---------------------------------------------
create table if not exists public.backtest_runs (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  symbols    text        not null check (length(symbols) <= 200),
  params     jsonb       not null check (octet_length(params::text) <= 5000),
  stats      jsonb       not null check (octet_length(stats::text) <= 5000),
  trades     jsonb       not null check (octet_length(trades::text) <= 4000000)
);
create index if not exists backtest_runs_mine on public.backtest_runs (user_id, created_at desc);
alter table public.backtest_runs enable row level security;
revoke all on public.backtest_runs from anon, authenticated;
grant select, delete on public.backtest_runs to authenticated;
grant insert (symbols, params, stats, trades) on public.backtest_runs to authenticated;
drop policy if exists "own runs: read" on public.backtest_runs;
drop policy if exists "own runs: add" on public.backtest_runs;
drop policy if exists "own runs: delete" on public.backtest_runs;
create policy "own runs: read"   on public.backtest_runs for select to authenticated using (user_id = (select auth.uid()));
create policy "own runs: add"    on public.backtest_runs for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own runs: delete" on public.backtest_runs for delete to authenticated using (user_id = (select auth.uid()));

-- keep the newest 100 runs of each user, so the free database does not fill up
create or replace function public.trim_backtest_runs() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.backtest_runs b where b.user_id = new.user_id and b.id in (
    select x.id from public.backtest_runs x where x.user_id = new.user_id order by x.created_at desc, x.id offset 100);
  return null;
end $$;
revoke all on function public.trim_backtest_runs() from public, anon, authenticated;
drop trigger if exists trim_backtest_runs on public.backtest_runs;
create trigger trim_backtest_runs after insert on public.backtest_runs for each row execute function public.trim_backtest_runs();

-- ---- "Delete my account": removes the login and, with it, everything above -------------------------------------------------------
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
