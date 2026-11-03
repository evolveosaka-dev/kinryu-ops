-- 有給 平均賃金 with the pay really paid (owner 2026-11-03: the hourly rate changed in October — 1,200/1,500 円
-- before, 1,235/1,544 円 from 2026-10 — so August / September must not be estimated at the October rate).
-- pay_actuals = 支給合計 per KOT person and month: 'kot' = KING OF TIME 給与 確定, 'o365' = the 給与計算 workbook
-- on Office 365 (people not paid through KOT 給与). Loaded outside the repo (amounts never in git). A month
-- without a row is estimated from KOT hours × the 給与計算 unit rates of that month.
-- Also: KOT monthly minutes keep night work apart from 所定 (assigned + unassigned + overtime are day minutes,
-- night + nightUnassigned + nightOvertime are night minutes), so total work = both. Fix the stored rows.
-- System Admin only. Idempotent.

create table if not exists public.pay_actuals (
  kot_code text not null,
  month date not null,
  amount integer not null check (amount >= 0),
  source text not null check (source in ('kot', 'o365')),
  note text,
  loaded_at timestamptz not null default now(),
  primary key (kot_code, month)
);

alter table public.pay_actuals enable row level security;
drop policy if exists pay_actuals_select on public.pay_actuals;
create policy pay_actuals_select on public.pay_actuals for select to authenticated using (public.is_payroll_admin());
drop policy if exists pay_actuals_write on public.pay_actuals;
create policy pay_actuals_write on public.pay_actuals for all to authenticated using (public.is_payroll_admin()) with check (public.is_payroll_admin());
revoke all on public.pay_actuals from anon;
grant select, insert, update, delete on public.pay_actuals to authenticated;

update public.kot_monthly m set
  total_work_min = coalesce((raw->>'assigned')::int, 0) + coalesce((raw->>'unassigned')::int, 0) + coalesce((raw->>'overtime')::int, 0)
    + coalesce((raw->>'night')::int, 0) + coalesce((raw->>'nightUnassigned')::int, 0) + coalesce((raw->>'nightOvertime')::int, 0),
  night_min = coalesce((raw->>'night')::int, 0) + coalesce((raw->>'nightUnassigned')::int, 0) + coalesce((raw->>'nightOvertime')::int, 0)
where raw ? 'assigned';
