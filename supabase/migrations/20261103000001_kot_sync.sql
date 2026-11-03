-- KING OF TIME (勤怠) → app, read only (owner 2026-11-03).
-- The KOT WebAPI only answers from whitelisted IPs, so the Edge Function kot-sync calls it through a Make.com
-- scenario (webhook → HTTP GET api.kingtime.jp → response); Make's us2 egress IPs are on the KOT token.
-- The token lives only in Make (HTTP API-key connection limited to https://api.kingtime.jp), never here.
-- Nightly at 3:00 JST (outside KOT's API blackout 8:30–10:00 / 17:30–18:30). System Admin only (same as 給与計算).
-- Idempotent: safe to run again.

create table if not exists public.kot_employees (
  key text primary key,                 -- KOT 従業員識別キー (never changes)
  code text not null,                   -- 従業員コード
  last_name text,
  first_name text,
  division_code text,
  division_name text,
  type_code text,
  type_name text,
  hired_date date,
  resignation_date date,
  day_contract_min integer,             -- 日の契約労働時間 (minutes)
  raw jsonb not null default '{}'::jsonb,
  synced_at timestamptz not null default now()
);

create table if not exists public.kot_monthly (
  employee_key text not null,
  month date not null,                  -- first day of the KOT month
  start_date date,
  end_date date,
  working_days numeric,                 -- 総勤務日数 as the KOT screen counts it (company half-day setting)
  weekday_working_days numeric,
  absent_days numeric,
  late_count integer,
  early_leave_count integer,
  total_work_min integer,               -- assigned + unassigned + overtime (所定 + 所定外 + 残業)
  night_min integer,
  break_min integer,
  paid_leave_days numeric,              -- 有休 取得日数
  paid_leave_min integer,               -- 有休 時間休
  is_closing boolean,
  raw jsonb not null default '{}'::jsonb,
  synced_at timestamptz not null default now(),
  primary key (employee_key, month)
);

create table if not exists public.kot_leave_balances (
  employee_key text not null,
  as_of date not null,                  -- 残休暇取得時点
  code integer not null,                -- 休暇区分コード (1 = 有休)
  name text,
  days numeric,
  minutes integer,
  synced_at timestamptz not null default now(),
  primary key (employee_key, as_of, code)
);

do $$
declare t text;
begin
  foreach t in array array['kot_employees', 'kot_monthly', 'kot_leave_balances'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_payroll_admin())', t || '_select', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

create index if not exists kot_monthly_month_idx on public.kot_monthly (month);

-- nightly 3:00 JST = 18:00 UTC
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    if exists (select 1 from cron.job where jobname = 'kot-sync-daily') then
      perform cron.unschedule('kot-sync-daily');
    end if;
    perform cron.schedule('kot-sync-daily', '0 18 * * *', $job$
      select net.http_post(
        url := replace((select decrypted_secret from vault.decrypted_secrets where name = 'sheets_sync_url'), '/sync-sheets', '/kot-sync'),
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sheets_sync_secret')),
        body := '{}'::jsonb,
        timeout_milliseconds := 300000)
    $job$);
  end if;
end $$;
