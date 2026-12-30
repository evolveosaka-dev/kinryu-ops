-- 金龍本部 accounts no longer read the shift table (owner, 2026-12-30; amends decisions 90 / 92 / 93).
--   * 全店舗シフト (store_shift_month, shift_month_imported): staff and managers only.
--   * 責任者 / サブ責任者 (store_leads_between, shift_leads_between): a 金龍本部 account gets only the shift running
--     now and the next one, whatever dates it asks for — the leaders' month could be read from these too.
-- Staff and managers: nothing changes.

-- the shift running now or the next one
create function public.is_now_or_next_slot(p_date date, p_shift text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.current_slot() n
     where (p_date, p_shift) = (n.business_date, n.shift)
        or (p_date, p_shift) = (case n.shift when 'late' then n.business_date + 1 else n.business_date end,
                                case n.shift when 'early' then 'middle' when 'middle' then 'late' else 'early' end))
$$;
revoke execute on function public.is_now_or_next_slot(date, text) from public, anon, authenticated;

create or replace function public.store_shift_month(p_store_mark text, p_month date)
returns table (id uuid, roster_name text, business_date date, shift text, store_mark text, start_min int, end_min int, original_end_min int)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.roster_name, a.business_date, a.shift, a.store_mark, a.start_min, a.end_min, a.original_end_min
  from public.shift_assignments a
  where public.is_active()
    and a.month = p_month and a.store_mark = p_store_mark and public.shift_visible(p_month)
    and (public.is_test_account() or not public.is_test_roster(a.roster_name))
  order by a.business_date, a.start_min, a.roster_name
$$;

create or replace function public.shift_month_imported(p_month date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.is_active() and public.shift_visible(p_month)
     and exists (select 1 from public.shift_assignments where month = p_month)
$$;

create or replace function public.store_leads_between(p_from date, p_to date)
returns table (business_date date, shift text, store_mark text, roster_name text, start_min integer, end_min integer,
               lead_role text, lead_rank smallint, manual boolean, profile_id uuid, phone text)
language sql stable security definer set search_path = ''
as $$
  select * from (
    select a.business_date, a.shift, a.store_mark, a.roster_name, a.start_min, a.end_min, r.lead_role, r.lead_rank,
           false as manual,
           (select p.id from public.profiles p
             where p.roster_name = a.roster_name and p.status = 'active'
               and (not p.is_test_account or public.is_test_account())
             order by p.created_at limit 1) as profile_id,
           null::text as phone
      from public.shift_assignments a
      join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
     where a.business_date between p_from and p_to
       and (public.is_test_account() or not public.is_test_roster(a.roster_name))
    union all
    select o.business_date, o.shift, o.store_mark, o.person_name,
           case o.shift when 'early' then 420 when 'middle' then 1020 else 1380 end,
           case o.shift when 'early' then 1020 when 'middle' then 1380 else 1860 end,
           o.lead_role, null::smallint, true, o.profile_id,
           case when not exists (select 1 from public.shift_assignments a
                                  where a.business_date = o.business_date and a.shift = o.shift
                                    and a.roster_name = coalesce(p.roster_name, o.person_name))
                then p.lead_phone end
      from public.lead_overrides o
      left join public.profiles p on p.id = o.profile_id
     where o.business_date between p_from and p_to
  ) x
   where (public.is_active() or (public.is_visitor() and public.is_now_or_next_slot(x.business_date, x.shift)))
     and p_to >= p_from and p_to - p_from <= 62
     and public.shift_visible(x.business_date)
   order by x.business_date, x.shift, x.store_mark, x.start_min, x.roster_name
$$;

create or replace function public.shift_leads_between(p_from date, p_to date)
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
   where (public.is_active() or (public.is_visitor() and public.is_now_or_next_slot(l.business_date, l.shift)))
     and p_to >= p_from and p_to - p_from <= 62
     and l.business_date between p_from and p_to
     and public.shift_visible(l.business_date)
     and (public.is_test_account() or not public.is_test_roster(l.roster_name))
   order by l.business_date, case l.shift when 'early' then 1 when 'middle' then 2 else 3 end
$$;
