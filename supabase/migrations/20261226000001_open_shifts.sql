-- 人が足りない日の募集 (owner 2026-12-26): the days on which the shift workbook still needs people are shown in the app,
-- everyone may apply (応募), a manager approves, and the shift is in the table at once.
--   open_shifts = one row per day × store × time with the number of people missing in the workbook (shift-sync counts it
--   from 必要人数 at every import, _shared/openShifts.ts). An approved person is added to shift_assignments with
--   open_shift_id; an import puts them back while the workbook does not have them, and once somebody typed them into the
--   workbook the row there wins. Free places = needed − rows with that open_shift_id, so nobody is counted twice.

create table public.open_shifts (
  id uuid primary key default gen_random_uuid(),
  business_date date not null,
  shift text not null check (shift in ('early', 'middle', 'late')),
  store_mark text not null check (store_mark in ('①', '⑤')),
  store_id uuid references public.stores (id),
  start_min int not null,
  end_min int not null check (end_min > start_min),
  needed int not null default 0 check (needed between 0 and 20),
  -- a manager stopped the 募集 of this row
  closed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_date, shift, store_mark, start_min, end_min)
);
create trigger open_shifts_updated before update on public.open_shifts for each row execute function public.set_updated_at();

create table public.open_shift_applications (
  id uuid primary key default gen_random_uuid(),
  open_shift_id uuid not null references public.open_shifts (id) on delete cascade,
  roster_name text not null,
  user_id uuid references public.profiles (id) on delete set null,
  status text not null default 'applied' check (status in ('applied', 'approved', 'declined', 'withdrawn', 'cancelled')),
  applied_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (open_shift_id, roster_name)
);
create trigger open_shift_applications_updated before update on public.open_shift_applications for each row execute function public.set_updated_at();

alter table public.shift_assignments add column open_shift_id uuid references public.open_shifts (id) on delete set null;
create index shift_assignments_open_shift on public.shift_assignments (open_shift_id) where open_shift_id is not null;

-- no direct access: read and written through the functions below
alter table public.open_shifts enable row level security;
alter table public.open_shift_applications enable row level security;
revoke all on public.open_shifts, public.open_shift_applications from anon, authenticated;

alter table public.push_queue drop constraint if exists push_queue_kind_check;
alter table public.push_queue add constraint push_queue_kind_check check (kind in (
  'test', 'recruit', 'named', 'decided', 'assigned', 'upload', 'mgr_change', 'mgr_incident', 'mgr_signup',
  'consent', 'schedule', 'comment', 'shift_request', 'inc_step', 'lost_step', 'chat',
  'open_shift', 'open_decided', 'mgr_open'));

/** Why this person cannot take that shift (null = can): works then / has that shift already / 28 h. */
create function public.open_shift_problem(p_name text, p_open uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  o public.open_shifts;
begin
  select * into o from public.open_shifts where id = p_open;
  if exists (select 1 from public.shift_assignments a where a.roster_name = p_name and a.business_date = o.business_date and a.shift = o.shift) then
    return jsonb_build_object('problem', 'busy', 'name', p_name);
  end if;
  return public.cover_problem(p_name, null, o.business_date, o.start_min, o.end_min);
end $$;

create function public.open_shift_free(p_open uuid) returns int
language sql stable security definer set search_path = ''
as $$
  select case when o.closed then 0 else greatest(0, o.needed - (select count(*)::int from public.shift_assignments a
    where a.open_shift_id = o.id and not public.is_test_roster(a.roster_name))) end
  from public.open_shifts o where o.id = p_open
$$;

create function public.open_shift_push_data(o public.open_shifts) returns jsonb
language sql immutable set search_path = ''
as $$ select jsonb_build_object('date', o.business_date, 'shift', o.shift, 'store', o.store_mark, 'from', o.start_min, 'to', o.end_min) $$;

/** Puts an approved person into the shift table (not when they work at that time by now). */
create function public.put_open_shift(p_application uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  x public.open_shift_applications;
  o public.open_shifts;
begin
  select * into x from public.open_shift_applications where id = p_application;
  select * into o from public.open_shifts where id = x.open_shift_id;
  if public.works_during(x.roster_name, o.business_date, o.start_min, o.end_min) then
    return;
  end if;
  insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw, open_shift_id)
  values (date_trunc('month', o.business_date)::date, o.business_date, o.shift, x.roster_name, o.store_mark, o.store_id, o.start_min, o.end_min,
          o.store_mark || (o.start_min / 60) || '-' || ((o.end_min / 60) % 24), o.id)
  on conflict (business_date, shift, roster_name) do nothing;
end $$;

/** shift-sync: the missing people of one month; rows not in the list have nobody missing any more. */
create function public.apply_open_shifts(p_month date, p_rows jsonb) returns int
language plpgsql security definer set search_path = ''
as $$
declare
  places int;
  r record;
begin
  update public.open_shifts set needed = 0 where date_trunc('month', business_date)::date = p_month and needed > 0;
  insert into public.open_shifts (business_date, shift, store_mark, store_id, start_min, end_min, needed)
  select (e ->> 'business_date')::date, e ->> 'shift', e ->> 'store_mark',
         (select s.id from public.stores s where s.code = case e ->> 'store_mark' when '①' then 'midosuji' when '⑤' then 'sennichimae' end),
         (e ->> 'start_min')::int, (e ->> 'end_min')::int, (e ->> 'needed')::int
  from jsonb_array_elements(p_rows) e
  where date_trunc('month', (e ->> 'business_date')::date)::date = p_month
  on conflict (business_date, shift, store_mark, start_min, end_min) do update set needed = excluded.needed;
  select coalesce(sum(public.open_shift_free(o.id)), 0)::int into places
  from public.open_shifts o
  where date_trunc('month', o.business_date)::date = p_month and public.shift_at(o.business_date, o.start_min) > now();
  -- one notice per person and month, once staff may see the month
  if places > 0 and public.tokyo_today() >= public.shift_visible_from(p_month) then
    for r in select p.id from public.profiles p where p.status = 'active' and p.roster_name is not null loop
      perform public.queue_push(r.id, 'open_shift', jsonb_build_object('n', places, 'month', extract(month from p_month)::int), '/absence?tab=recruit', false,
                                'open|' || p_month || '|' || r.id);
    end loop;
  end if;
  return places;
end $$;

/** For the caller: the shifts that still need people, and the ones they applied for. */
create function public.open_shift_list()
returns table (id uuid, business_date date, shift text, store_mark text, start_min int, end_min int, free int, applicants int,
               my_application uuid, my_status text, problem jsonb)
language sql stable security definer set search_path = ''
as $$
  with me as (select public.my_roster_name() as name where public.is_active())
  select o.id, o.business_date, o.shift, o.store_mark, o.start_min, o.end_min, public.open_shift_free(o.id),
         (select count(*)::int from public.open_shift_applications y where y.open_shift_id = o.id and y.status = 'applied'),
         x.id, x.status,
         case when coalesce(x.status, '') not in ('applied', 'approved') then public.open_shift_problem(me.name, o.id) end
  from public.open_shifts o
  cross join me
  left join public.open_shift_applications x on x.open_shift_id = o.id and x.roster_name = me.name and x.status <> 'withdrawn'
  where me.name is not null and public.shift_visible(o.business_date)
    and public.shift_at(o.business_date, o.start_min) > now()
    and (public.open_shift_free(o.id) > 0 or x.status in ('applied', 'approved'))
  order by o.business_date, o.start_min, o.store_mark
$$;

create function public.apply_open_shift(p_open uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me text := public.my_roster_name();
  o public.open_shifts;
  bad jsonb;
  xid uuid;
begin
  if not public.is_active() or me is null then
    raise exception 'no shift-table name' using errcode = '42501';
  end if;
  if public.is_test_profile(auth.uid()) then
    raise exception 'test account: read only' using errcode = '42501';
  end if;
  select * into o from public.open_shifts where id = p_open;
  if not found or not public.shift_visible(o.business_date) or public.shift_at(o.business_date, o.start_min) <= now() or public.open_shift_free(o.id) = 0 then
    raise exception 'not open' using errcode = '22023';
  end if;
  if exists (select 1 from public.open_shift_applications where open_shift_id = o.id and roster_name = me and status in ('applied', 'approved')) then
    raise exception 'already applied' using errcode = '22023';
  end if;
  bad := public.open_shift_problem(me, o.id);
  if bad is not null then
    raise exception 'cover_problem:%', bad::text using errcode = '22023';
  end if;
  insert into public.open_shift_applications (open_shift_id, roster_name, user_id)
  values (o.id, me, auth.uid())
  on conflict (open_shift_id, roster_name) do update
    set status = 'applied', user_id = excluded.user_id, applied_at = now(), decided_by = null, decided_at = null
  returning id into xid;
  perform public.push_managers('mgr_open', public.open_shift_push_data(o) || jsonb_build_object('name', me), '/manager/attendance?tab=open', false,
                               'open-a|' || xid || '|' || extract(epoch from now())::bigint, auth.uid());
  return xid;
end $$;

create function public.withdraw_open_shift(p_application uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.open_shift_applications set status = 'withdrawn'
  where id = p_application and status = 'applied' and roster_name = public.my_roster_name() and public.is_active();
  if not found then
    raise exception 'cannot withdraw' using errcode = '42501';
  end if;
end $$;

/** Managers: every row from today on with its applications (problem = why the person cannot, for waiting ones). */
create function public.open_shift_admin()
returns table (id uuid, business_date date, shift text, store_mark text, start_min int, end_min int, needed int, free int, closed boolean, applications jsonb)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.business_date, o.shift, o.store_mark, o.start_min, o.end_min, o.needed, public.open_shift_free(o.id), o.closed,
         coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.roster_name, 'status', x.status, 'applied_at', x.applied_at,
                     'problem', case when x.status = 'applied' then public.open_shift_problem(x.roster_name, o.id) end) order by x.applied_at)
                   from public.open_shift_applications x where x.open_shift_id = o.id and x.status in ('applied', 'approved')), '[]')
  from public.open_shifts o
  where public.is_manager() and public.shift_at(o.business_date, o.end_min) > now()
    and (o.needed > 0 or exists (select 1 from public.open_shift_applications x where x.open_shift_id = o.id and x.status in ('applied', 'approved')))
  order by o.business_date, o.start_min, o.store_mark
$$;

create function public.decide_open_shift(p_application uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  x public.open_shift_applications;
  o public.open_shifts;
  bad jsonb;
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_profile(auth.uid()) then
    raise exception 'test account: read only' using errcode = '42501';
  end if;
  select * into x from public.open_shift_applications where id = p_application for update;
  if not found or x.status <> 'applied' then
    raise exception 'not open' using errcode = '22023';
  end if;
  -- two managers at once: one place is given once
  select * into o from public.open_shifts where id = x.open_shift_id for update;
  if p_approve then
    if public.open_shift_free(o.id) = 0 then
      raise exception 'no free place' using errcode = '22023';
    end if;
    bad := public.open_shift_problem(x.roster_name, o.id);
    if bad is not null then
      raise exception 'cover_problem:%', bad::text using errcode = '22023';
    end if;
  end if;
  update public.open_shift_applications set status = case when p_approve then 'approved' else 'declined' end, decided_by = auth.uid(), decided_at = now() where id = x.id;
  if p_approve then
    perform public.put_open_shift(x.id);
    perform public.check_visa_hours();
  end if;
  perform public.queue_push(public.profile_of_roster(x.roster_name), 'open_decided', public.open_shift_push_data(o) || jsonb_build_object('ok', p_approve),
                            case when p_approve then '/schedule' else '/absence?tab=recruit' end, p_approve, 'open-d|' || x.id || '|' || extract(epoch from now())::bigint);
end $$;

/** Takes an approved person out again (before the shift). A row typed into the workbook stays: it is changed there. */
create function public.cancel_open_shift(p_application uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  x public.open_shift_applications;
  o public.open_shifts;
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_profile(auth.uid()) then
    raise exception 'test account: read only' using errcode = '42501';
  end if;
  select * into x from public.open_shift_applications where id = p_application for update;
  if not found or x.status <> 'approved' then
    raise exception 'not approved' using errcode = '22023';
  end if;
  select * into o from public.open_shifts where id = x.open_shift_id;
  update public.open_shift_applications set status = 'cancelled', decided_by = auth.uid(), decided_at = now() where id = x.id;
  delete from public.shift_assignments where open_shift_id = o.id and roster_name = x.roster_name;
  perform public.queue_push(public.profile_of_roster(x.roster_name), 'open_decided', public.open_shift_push_data(o) || jsonb_build_object('ok', false, 'cancelled', true),
                            '/schedule', true, 'open-c|' || x.id || '|' || extract(epoch from now())::bigint);
end $$;

create function public.close_open_shift(p_open uuid, p_closed boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_profile(auth.uid()) then
    raise exception 'test account: read only' using errcode = '42501';
  end if;
  update public.open_shifts set closed = p_closed where id = p_open;
end $$;

revoke execute on function public.open_shift_problem(text, uuid), public.open_shift_free(uuid), public.open_shift_push_data(public.open_shifts),
  public.put_open_shift(uuid), public.apply_open_shifts(date, jsonb) from public, anon, authenticated;
grant execute on function public.apply_open_shifts(date, jsonb) to service_role;
revoke execute on function public.open_shift_list(), public.apply_open_shift(uuid), public.withdraw_open_shift(uuid), public.open_shift_admin(),
  public.decide_open_shift(uuid, boolean), public.cancel_open_shift(uuid), public.close_open_shift(uuid, boolean) from public, anon;
grant execute on function public.open_shift_list(), public.apply_open_shift(uuid), public.withdraw_open_shift(uuid), public.open_shift_admin(),
  public.decide_open_shift(uuid, boolean), public.cancel_open_shift(uuid), public.close_open_shift(uuid, boolean) to authenticated;

-- the live definition of 20261017000007 ff. with the approved applications put back after an import
CREATE OR REPLACE FUNCTION public.apply_shift_import(p_month date, p_rows jsonb, p_source text, p_by uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  base jsonb;
  ext jsonb;
  diff jsonb;
  n int;
  n_diff int;
  log_id bigint;
  shadow record;
begin
  p_rows := coalesce((select jsonb_agg(r) from jsonb_array_elements(p_rows) r
                      where date_trunc('month', (r ->> 'business_date')::date)::date = p_month), '[]');
  -- the previous workbook of the month, or the app's rows (shift-table end, test copies left out)
  select l.rows into base from public.shift_import_log l where l.month = p_month order by l.imported_at desc, l.id desc limit 1;
  if base is null then
    select coalesce(jsonb_agg(jsonb_build_object('business_date', a.business_date, 'shift', a.shift, 'roster_name', a.roster_name,
             'store_mark', a.store_mark, 'start_min', a.start_min, 'end_min', coalesce(a.original_end_min, a.end_min), 'raw', a.raw)), '[]')
      into base
    from public.shift_assignments a
    where a.month = p_month and not exists (select 1 from public.test_shadows t where t.test_roster = a.roster_name)
      and not public.is_test_roster(a.roster_name);
  end if;

  with o as (
    select r ->> 'business_date' d, r ->> 'shift' s, r ->> 'roster_name' nm, r ->> 'store_mark' m,
           (r ->> 'start_min')::int st, (r ->> 'end_min')::int en, r ->> 'raw' raw
    from jsonb_array_elements(base) r
  ), w as (
    select r ->> 'business_date' d, r ->> 'shift' s, r ->> 'roster_name' nm, r ->> 'store_mark' m,
           (r ->> 'start_min')::int st, (r ->> 'end_min')::int en, r ->> 'raw' raw
    from jsonb_array_elements(p_rows) r
  ), x as (
    select coalesce(w.d, o.d) d, coalesce(w.s, o.s) s, coalesce(w.nm, o.nm) nm,
           case when o.d is null then 'added' when w.d is null then 'removed' else 'changed' end kind,
           o.raw before, w.raw after
    from w full join o on o.d = w.d and o.s = w.s and o.nm = w.nm
    where o.d is null or w.d is null or (o.m, o.st, o.en) is distinct from (w.m, w.st, w.en)
  )
  select coalesce(jsonb_agg(jsonb_build_object('date', d, 'shift', s, 'name', nm, 'kind', kind, 'before', before, 'after', after)
                            order by d, array_position(array['early', 'middle', 'late'], s), nm), '[]'), count(*)
    into diff, n_diff
  from x;
  -- a month seen for the first time (nothing in the app yet) is the baseline, not a list of changes
  if jsonb_array_length(base) = 0 then
    diff := '[]';
    n_diff := 0;
  end if;

  -- extensions for the 朝礼・巡回 (scripts/duties-from-plan.mjs) survive when the workbook keeps that shift
  select coalesce(jsonb_agg(jsonb_build_object('d', a.business_date, 's', a.shift, 'nm', a.roster_name, 'st', a.start_min,
                                               'en', a.end_min, 'orig', a.original_end_min)), '[]')
    into ext
  from public.shift_assignments a where a.month = p_month and a.original_end_min is not null;

  delete from public.shift_assignments where month = p_month;
  insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
  select p_month, (r ->> 'business_date')::date, r ->> 'shift', r ->> 'roster_name', r ->> 'store_mark',
         (select st.id from public.stores st where st.code = case r ->> 'store_mark' when '①' then 'midosuji' when '⑤' then 'sennichimae' end),
         (r ->> 'start_min')::int, (r ->> 'end_min')::int, r ->> 'raw'
  from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  update public.shift_assignments a
     set end_min = (e ->> 'en')::int, original_end_min = (e ->> 'orig')::int
    from jsonb_array_elements(ext) e
   where a.month = p_month and a.business_date = (e ->> 'd')::date and a.shift = e ->> 's' and a.roster_name = e ->> 'nm'
     and a.start_min = (e ->> 'st')::int and a.end_min = (e ->> 'orig')::int;
  insert into public.staff_roster (name)
  select distinct r ->> 'roster_name' from jsonb_array_elements(p_rows) r
  on conflict (name) do nothing;
  -- 足りない日の応募 already approved (before 休み・代わり: the person may have reported an absence for that shift)
  perform public.put_open_shift(x.id)
  from public.open_shift_applications x join public.open_shifts o on o.id = x.open_shift_id
  where x.status = 'approved' and date_trunc('month', o.business_date)::date = p_month
  order by x.decided_at;
  -- 休み・代わり already approved for this month
  perform public.apply_shift_change(c.id)
  from public.shift_changes c
  where c.status = 'approved'
    and (date_trunc('month', c.business_date)::date = p_month or date_trunc('month', c.give_date)::date = p_month)
  order by c.decided_at;
  -- the test accounts' copy of a real person's month
  for shadow in select * from public.test_shadows loop
    insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw, original_end_min)
    select month, business_date, shift, shadow.test_roster, store_mark, store_id, start_min, end_min, raw, original_end_min
    from public.shift_assignments where month = p_month and roster_name = shadow.source_roster
    on conflict (business_date, shift, roster_name) do nothing;
  end loop;

  if n_diff > 0 or not exists (select 1 from public.shift_import_log l where l.month = p_month) then
    insert into public.shift_import_log (month, source, imported_by, rows, changes, n_changes)
    values (p_month, p_source, p_by, p_rows, diff, n_diff)
    returning id into log_id;
  end if;
  perform public.check_visa_hours();
  return jsonb_build_object('rows', n, 'changes', n_diff, 'log_id', log_id);
end $function$;
