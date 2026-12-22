-- 責任者 / サブ責任者 per store × shift (owner, 2026-12-22).
--
-- The monthly shift workbook (from 2027-01) has, for each day × shift, the columns 御堂筋 / 千日前 × 責任者 /
-- サブ責任者: everyone of a fixed list who works that shift at that store. The app works them out the same
-- way from shift_assignments, so approved 休み・代わり are taken into account:
--   * staff_roster.lead_role  = 'chief' (責任者) | 'sub' (サブ責任者) | null, lead_rank = priority (1 = first).
--     Kept by shift-table name because most candidates have no account (managers tick it in 名簿 / ユーザー).
--   * A 管理者 (role manager) is 責任者 by default (trigger below; can be unticked afterwards).
--   * store_leads_between(): the leader-list people working each date × shift × store, with their times.
--     The app keeps, for every part of the shift, the highest-priority person working then
--     (e.g. A 7–11 then B 11–17) — src/domain/storeLeads.ts.
-- シフト担当 (decision 90) stays; it no longer needs a personal phone: 金龍本部 calls the store where the
-- シフト担当 works (shift_leads_between now returns that store instead of the person's phone).
-- Role visitor is shown as 金龍本部 (texts only).

alter table public.staff_roster
  add column lead_role text check (lead_role in ('chief', 'sub')),
  add column lead_rank smallint check (lead_rank between 1 and 99);

-- ---------------------------------------------------------------------------
-- 管理者 → 責任者 by default (when becoming a manager or getting a shift-table name as a manager)
-- ---------------------------------------------------------------------------
create function public.manager_default_chief() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.role = 'manager' and new.roster_name is not null and new.status = 'active' and not new.is_test_account
     and (tg_op = 'INSERT'
          or new.role is distinct from old.role
          or new.roster_name is distinct from old.roster_name
          or new.status is distinct from old.status) then
    update public.staff_roster r
       set lead_role = 'chief',
           lead_rank = coalesce(case when r.lead_role = 'chief' then r.lead_rank end,
                                (select coalesce(max(x.lead_rank), 0) + 1 from public.staff_roster x where x.lead_role = 'chief'))
     where r.name = new.roster_name and r.lead_role is distinct from 'chief';
  end if;
  return new;
end $$;
revoke execute on function public.manager_default_chief() from public, anon, authenticated;

create trigger profiles_manager_chief after insert or update of role, roster_name, status on public.profiles
  for each row execute function public.manager_default_chief();

-- existing managers
update public.staff_roster r set lead_role = 'chief'
 where r.lead_role is null
   and exists (select 1 from public.profiles p
                where p.roster_name = r.name and p.role = 'manager' and p.status = 'active' and not p.is_test_account);

-- ---------------------------------------------------------------------------
-- 責任者 / サブ責任者 candidates on shift (staff, managers, 金龍本部; at most 62 days)
-- ---------------------------------------------------------------------------
create function public.store_leads_between(p_from date, p_to date)
returns table (business_date date, shift text, store_mark text, roster_name text, start_min int, end_min int,
               lead_role text, lead_rank smallint)
language sql stable security definer set search_path = ''
as $$
  select a.business_date, a.shift, a.store_mark, a.roster_name, a.start_min, a.end_min, r.lead_role, r.lead_rank
    from public.shift_assignments a
    join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
   where (public.is_active() or public.is_visitor())
     and p_to >= p_from and p_to - p_from <= 62
     and a.business_date between p_from and p_to
     and (public.is_test_account() or not public.is_test_roster(a.roster_name))
   order by a.business_date, a.shift, a.store_mark, a.start_min, a.roster_name
$$;
revoke execute on function public.store_leads_between(date, date) from public, anon;
grant execute on function public.store_leads_between(date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- シフト担当: candidates also 責任者 / サブ責任者; no personal phone needed
-- ---------------------------------------------------------------------------
create or replace function public.lead_candidate(p_name text)
returns public.profiles
language sql stable security definer set search_path = ''
as $$
  select p.* from public.profiles p
   where p.roster_name = p_name and p.status = 'active'
     and (p.can_lead_shift or p.role in ('manager', 'admin')
          or exists (select 1 from public.staff_roster r where r.name = p_name and r.lead_role is not null))
     and (not p.is_test_account or public.is_test_account())
   order by p.created_at
   limit 1
$$;
revoke execute on function public.lead_candidate(text) from public, anon, authenticated;

create or replace function public.set_shift_lead(p_date date, p_shift text, p_name text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who public.profiles;
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_account() then
    raise exception 'test account: read only (shift_leads)' using errcode = '42501';
  end if;
  if p_shift not in ('early', 'middle', 'late') then
    raise exception 'bad shift' using errcode = '22023';
  end if;
  if p_name is null then
    delete from public.shift_leads where business_date = p_date and shift = p_shift;
    return;
  end if;
  who := public.lead_candidate(p_name);
  if who.id is null then
    raise exception 'not_lead_candidate' using errcode = '23514';
  end if;
  insert into public.shift_leads (business_date, shift, roster_name, set_by)
  values (p_date, p_shift, p_name, auth.uid())
  on conflict (business_date, shift) do update
    set roster_name = excluded.roster_name, set_by = excluded.set_by
    where public.shift_leads.roster_name is distinct from excluded.roster_name;
end $$;

-- store_mark = where the シフト担当 works that date × shift (earliest start; null = not working it).
-- The app shows that store's phone number.
drop function public.shift_leads_between(date, date);
create function public.shift_leads_between(p_from date, p_to date)
returns table (business_date date, shift text, roster_name text, store_mark text, is_now boolean, is_next boolean)
language sql stable security definer set search_path = ''
as $$
  with now_slot as (select * from public.current_slot()),
  next_slot as (
    select case n.shift when 'late' then n.business_date + 1 else n.business_date end as business_date,
           case n.shift when 'early' then 'middle' when 'middle' then 'late' else 'early' end as shift
      from now_slot n
  )
  select l.business_date, l.shift, l.roster_name,
         (select a.store_mark from public.shift_assignments a
           where a.business_date = l.business_date and a.shift = l.shift and a.roster_name = l.roster_name
           order by a.start_min limit 1),
         (l.business_date, l.shift) = (select business_date, shift from now_slot),
         (l.business_date, l.shift) = (select business_date, shift from next_slot)
    from public.shift_leads l
   where (public.is_active() or public.is_visitor())
     and p_to >= p_from and p_to - p_from <= 62
     and l.business_date between p_from and p_to
     and (public.is_test_account() or not public.is_test_roster(l.roster_name))
   order by l.business_date, case l.shift when 'early' then 1 when 'middle' then 2 else 3 end
$$;
revoke execute on function public.shift_leads_between(date, date) from public, anon;
grant execute on function public.shift_leads_between(date, date) to authenticated;
