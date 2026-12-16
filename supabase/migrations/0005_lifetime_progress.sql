-- Lifetime progress — running totals and kept badges
--
-- The app only reads the newest 100 session_results rows, and it used to
-- derive XP, level, session counts, streaks and badges from those alone, so
-- they could go down as old runs dropped out of that window. This keeps a
-- per-account running record that doesn't depend on the window.
--
--   user_progress        one row per account: sessions, correct answers,
--                        perfect runs, day streak, and earned badges
--                        (badge id → time first earned)
--   session_results.local_day
--                        the player's own calendar day for the run, sent by
--                        the app, so the streak follows their local days
--   bump_user_progress   trigger on session_results inserts that counts the
--                        run into user_progress (the app never writes
--                        counters itself, so two devices can't race)
--   merge_user_progress  RPC the app calls to add earned badges and raise the
--                        best streak; it can only add badges and only raise
--                        the streak, never take anything away
--
-- RLS: users can read and delete (Reset progress) their own row only. There
-- are no insert/update policies: rows change only through the trigger and
-- merge_user_progress, which are security definer and act on auth.uid() /
-- the inserted row's user_id (already checked by session_results' RLS).
--
-- Backfill: each account's sessions / correct / perfect come from ALL of its
-- existing session_results rows (not just the newest 100). Streaks and badges
-- are filled in by the app from the account's history on next sign-in.
--
-- Additive and safe to run once. Rolling back: drop the trigger, the two
-- functions, the table and the local_day column.

begin;

alter table public.session_results add column if not exists local_day date;

create table if not exists public.user_progress (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  sessions    int not null default 0,
  correct     int not null default 0,
  perfect     int not null default 0,
  best_streak int not null default 0,
  streak_day  date,
  streak_run  int not null default 0,
  badges      jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table public.user_progress enable row level security;

drop policy if exists "user_progress_select_own" on public.user_progress;
create policy "user_progress_select_own" on public.user_progress
  for select using (auth.uid() = user_id);

drop policy if exists "user_progress_delete_own" on public.user_progress;
create policy "user_progress_delete_own" on public.user_progress
  for delete using (auth.uid() = user_id);

-- ─────────────────────────────────────────────
-- Backfill from existing runs. Lock out new inserts until the trigger exists,
-- so no run is counted twice or missed.
-- ─────────────────────────────────────────────
lock table public.session_results in share row exclusive mode;

insert into public.user_progress (user_id, sessions, correct, perfect)
select
  user_id,
  count(*),
  coalesce(sum(score), 0),
  count(*) filter (where total > 0 and score = total)
from public.session_results
group by user_id
on conflict (user_id) do nothing;

-- ─────────────────────────────────────────────
-- Count each new run
-- ─────────────────────────────────────────────
create or replace function public.bump_user_progress()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p   public.user_progress%rowtype;
  run int;
begin
  insert into public.user_progress (user_id) values (new.user_id)
  on conflict (user_id) do nothing;

  select * into p from public.user_progress where user_id = new.user_id for update;

  -- Same day, or an earlier day (clock or time-zone change): keep the run.
  run := p.streak_run;
  if new.local_day is not null then
    if p.streak_day is null or new.local_day > p.streak_day + 1 then
      run := 1;
    elsif new.local_day = p.streak_day + 1 then
      run := p.streak_run + 1;
    end if;
  end if;

  update public.user_progress set
    sessions    = p.sessions + 1,
    correct     = p.correct + greatest(coalesce(new.score, 0), 0),
    perfect     = p.perfect + case when coalesce(new.total, 0) > 0 and new.score = new.total then 1 else 0 end,
    streak_run  = run,
    streak_day  = case
                    when new.local_day is not null and (p.streak_day is null or new.local_day > p.streak_day)
                      then new.local_day
                    else p.streak_day
                  end,
    best_streak = greatest(p.best_streak, run),
    updated_at  = now()
  where user_id = new.user_id;

  return new;
end;
$$;

revoke all on function public.bump_user_progress() from public, anon, authenticated;

drop trigger if exists on_session_result_inserted on public.session_results;
create trigger on_session_result_inserted
  after insert on public.session_results
  for each row execute function public.bump_user_progress();

-- ─────────────────────────────────────────────
-- Add earned badges / raise the streak (called by the app)
-- ─────────────────────────────────────────────
create or replace function public.merge_user_progress(
  p_best_streak int   default 0,
  p_streak_day  date  default null,
  p_streak_run  int   default 0,
  p_badges      jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid    uuid := auth.uid();
  v_badges jsonb := coalesce(p_badges, '{}'::jsonb);
begin
  if uid is null then
    raise exception 'not signed in';
  end if;
  if jsonb_typeof(v_badges) <> 'object' or pg_column_size(v_badges) > 8192 then
    raise exception 'badges must be a small object';
  end if;

  insert into public.user_progress (user_id) values (uid)
  on conflict (user_id) do nothing;

  update public.user_progress u set
    -- Existing entries win, so a badge keeps the time it was first earned.
    badges      = v_badges || u.badges,
    best_streak = greatest(u.best_streak, coalesce(p_best_streak, 0), coalesce(p_streak_run, 0)),
    streak_run  = case
                    when p_streak_day is null then u.streak_run
                    when u.streak_day is null or p_streak_day > u.streak_day then greatest(coalesce(p_streak_run, 0), 0)
                    when p_streak_day = u.streak_day then greatest(u.streak_run, coalesce(p_streak_run, 0))
                    else u.streak_run
                  end,
    streak_day  = case
                    when p_streak_day is not null and (u.streak_day is null or p_streak_day > u.streak_day)
                      then p_streak_day
                    else u.streak_day
                  end,
    updated_at  = now()
  where u.user_id = uid;
end;
$$;

revoke all on function public.merge_user_progress(int, date, int, jsonb) from public, anon;
grant execute on function public.merge_user_progress(int, date, int, jsonb) to authenticated;

commit;
