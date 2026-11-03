-- シフト表の名前 ↔ KING OF TIME の従業員 (owner 2026-11-03). System Admin only (same as 給与計算 / 有給).
-- The shift table uses short names (バンダラ, カン) and KOT full names, so names alone are ambiguous.
-- refresh_kot_links() links names that are not linked yet:
--   1. code: 給与計算 staff_code EVO000xxx ↔ KOT code whose number after the prefix is xxx (5-384, 1-377, 369)
--   2. name: exactly one KOT person whose full name contains the short name (NFKC, spaces / ー removed,
--      へ→ヘ); with several, 正社員 in 給与計算 ↔ KOT 雇用区分 1000 may decide
-- Links set by hand (method manual) are never changed. Idempotent.

create table if not exists public.kot_links (
  roster_name text primary key,
  kot_code text not null unique,
  method text not null check (method in ('code', 'name', 'manual')),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

alter table public.kot_links enable row level security;
drop policy if exists kot_links_select on public.kot_links;
create policy kot_links_select on public.kot_links for select to authenticated using (public.is_payroll_admin());
drop policy if exists kot_links_write on public.kot_links;
create policy kot_links_write on public.kot_links for all to authenticated using (public.is_payroll_admin()) with check (public.is_payroll_admin());
revoke all on public.kot_links from anon;
grant select, insert, update, delete on public.kot_links to authenticated;

create or replace function public.kot_norm(s text) returns text
language sql immutable as $$
  select translate(regexp_replace(normalize(coalesce(s, ''), NFKC), '[\s・ー]', '', 'g'), 'へべぺ', 'ヘベペ')
$$;

create or replace function public.refresh_kot_links() returns integer
language plpgsql security definer set search_path = public as $$
declare
  r record;
  hit text;
  n integer := 0;
begin
  if auth.uid() is not null and not public.is_payroll_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- drop automatic links whose KOT person is gone
  delete from kot_links l where l.method <> 'manual' and not exists (select 1 from kot_employees e where e.code = l.kot_code);

  -- 1. by code number (all of them first, so a name match cannot take someone a code points to)
  for r in
    select s.name, ps.staff_code
    from staff_roster s join payroll_staff ps on ps.roster_name = s.name
    where ps.staff_code ~ '^EVO0*[0-9]+$' and not exists (select 1 from kot_links l where l.roster_name = s.name)
  loop
    select e.code into hit from kot_employees e
    where substring(e.code from '([0-9]+)$')::int = substring(r.staff_code from '([0-9]+)$')::int
      and not exists (select 1 from kot_links l where l.kot_code = e.code)
      and (select count(*) from kot_employees e2 where substring(e2.code from '([0-9]+)$')::int = substring(r.staff_code from '([0-9]+)$')::int) = 1;
    if hit is not null then
      insert into kot_links (roster_name, kot_code, method) values (r.name, hit, 'code') on conflict do nothing;
      n := n + 1;
    end if;
    hit := null;
  end loop;

  -- 2. by name (only when exactly one person fits)
  for r in
    select s.name, ps.kind
    from staff_roster s left join payroll_staff ps on ps.roster_name = s.name
    where not exists (select 1 from kot_links l where l.roster_name = s.name)
  loop
    hit := null;
    if length(kot_norm(r.name)) >= 2 then
      with c as (
        select e.code, e.type_code from kot_employees e
        where kot_norm(e.last_name || coalesce(e.first_name, '')) like '%' || kot_norm(r.name) || '%'
          and not exists (select 1 from kot_links l where l.kot_code = e.code)
      )
      select case
        when (select count(*) from c) = 1 then (select code from c)
        when r.kind = '正社員' and (select count(*) from c where type_code = '1000') = 1 then (select code from c where type_code = '1000')
      end into hit;
      if hit is not null then
        insert into kot_links (roster_name, kot_code, method) values (r.name, hit, 'name') on conflict do nothing;
        n := n + 1;
      end if;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function public.refresh_kot_links() from public, anon;
grant execute on function public.refresh_kot_links() to authenticated, service_role;

-- days with a shift per roster name and month (for checking a link against KOT's 出勤日数)
create or replace function public.roster_month_days(p_from date, p_to date)
returns table (roster_name text, month date, days integer)
language sql stable security definer set search_path = public as $$
  select s.roster_name, date_trunc('month', s.business_date)::date, count(distinct s.business_date)::int
  from shift_assignments s
  where public.is_payroll_admin() and s.business_date between p_from and p_to
  group by 1, 2
$$;
revoke execute on function public.roster_month_days(date, date) from public, anon;
grant execute on function public.roster_month_days(date, date) to authenticated;

select public.refresh_kot_links();
