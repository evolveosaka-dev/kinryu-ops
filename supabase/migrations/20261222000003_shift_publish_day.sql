-- Owner 2026-12-22: the shift table of month M is shown to staff (and 金龍本部) from the 25th of month M-1 (Tokyo);
-- before that only managers see it. Every way to read shifts as staff goes through shift_visible().
-- The functions below are the live definitions with only that condition added.
-- Also: シフト希望 answered outside the app (Google Form) wait in shift_request_imports until the person has an account.

create function public.shift_visible_from(p_date date)
returns date language sql immutable parallel safe set search_path = ''
as $$ select (date_trunc('month', p_date::timestamp) - interval '1 month' + interval '24 days')::date $$;

create function public.shift_visible(p_date date)
returns boolean language sql stable security definer set search_path = ''
as $$ select public.tokyo_today() >= public.shift_visible_from(p_date) or public.is_manager() $$;

revoke execute on function public.shift_visible_from(date), public.shift_visible(date) from public, anon;
grant execute on function public.shift_visible_from(date), public.shift_visible(date) to authenticated, service_role;

alter policy shift_assignments_select on public.shift_assignments
  using ((public.is_manager() and (public.is_test_account() or not public.is_test_roster(roster_name)))
         or (roster_name = public.my_roster_name() and public.shift_visible(business_date)));
alter policy duty_assignments_select on public.duty_assignments
  using ((public.is_manager() and (public.is_test_account() or not public.is_test_roster(roster_name)))
         or (roster_name = public.my_roster_name() and public.shift_visible(business_date)));


CREATE OR REPLACE FUNCTION public.available_covers(p_date date, p_shift text, p_leave_min integer DEFAULT NULL::integer)
 RETURNS TABLE(roster_name text, choice text, until_1730 boolean, problem jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me text := public.my_roster_name();
  a public.shift_assignments;
begin
  if not public.is_active() or me is null then
    raise exception 'no shift-table name' using errcode = '42501';
  end if;
  select * into a from public.shift_assignments s where s.roster_name = me and s.business_date = p_date and s.shift = p_shift and public.shift_visible(p_date);
  if not found then
    raise exception 'no such shift' using errcode = '22023';
  end if;
  return query
    select p.roster_name,
           r.days -> p_date::text ->> p_shift,
           coalesce((r.days -> p_date::text ->> 'early_until_1730')::boolean, false),
           public.cover_problem(p.roster_name, me, p_date, coalesce(p_leave_min, a.start_min), a.end_min)
    from public.shift_requests r
    join public.profiles p on p.id = r.user_id
    where r.month = date_trunc('month', p_date)::date
      and p.status = 'active' and not p.is_test_account
      and p.roster_name is not null and p.roster_name <> me
      and coalesce(r.days -> p_date::text ->> p_shift, '') <> ''
      and not exists (select 1 from public.shift_assignments x
                      where x.roster_name = p.roster_name and x.business_date = p_date and x.shift = p_shift)
    order by (public.cover_problem(p.roster_name, me, p_date, coalesce(p_leave_min, a.start_min), a.end_min) is not null), p.roster_name;
end $function$;

CREATE OR REPLACE FUNCTION public.check_cover(p_date date, p_shift text, p_kind text, p_leave_min integer, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me text := public.my_roster_name();
  a public.shift_assignments;
begin
  if not public.is_active() or me is null then
    raise exception 'no shift-table name' using errcode = '42501';
  end if;
  select * into a from public.shift_assignments where roster_name = me and business_date = p_date and shift = p_shift and public.shift_visible(p_date);
  if not found then
    raise exception 'no such shift' using errcode = '22023';
  end if;
  return public.cover_problem(btrim(p_name), me, p_date, case when p_kind = 'early_leave' and p_leave_min is not null then p_leave_min else a.start_min end, a.end_min);
end $function$;

CREATE OR REPLACE FUNCTION public.offer_shift_cover(p_change uuid, p_give_date date DEFAULT NULL::date, p_give_shift text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me text := public.my_roster_name();
  c public.shift_changes;
  g public.shift_assignments;
  oid uuid;
  over jsonb;
begin
  if not public.is_active() or me is null then
    raise exception 'no shift-table name' using errcode = '42501';
  end if;
  select * into c from public.shift_changes where id = p_change;
  if not found or c.status <> 'open' or not c.recruit or c.roster_name = me or c.is_test or not public.shift_visible(c.business_date) then
    raise exception 'not open' using errcode = '22023';
  end if;
  if public.works_during(me, c.business_date, case when c.kind = 'early_leave' then c.leave_min else c.start_min end, c.end_min) then
    raise exception 'you work at that time' using errcode = '22023';
  end if;
  over := public.visa_over(me, c.business_date, public.worked_min(case when c.kind = 'early_leave' then c.leave_min else c.start_min end, c.end_min), p_give_date, p_give_shift);
  if over is not null then
    raise exception 'cover_problem:%', (over || jsonb_build_object('problem', 'visa', 'name', me))::text using errcode = '22023';
  end if;
  if p_give_date is not null then
    if not c.swap_ok then
      raise exception 'no swap' using errcode = '22023';
    end if;
    select * into g from public.shift_assignments where roster_name = me and business_date = p_give_date and shift = p_give_shift and public.shift_visible(p_give_date);
    if not found or public.shift_at(p_give_date, g.start_min) <= now() then
      raise exception 'no such shift' using errcode = '22023';
    end if;
    if public.works_during(c.roster_name, p_give_date, g.start_min, g.end_min) then
      raise exception 'they work at that time' using errcode = '22023';
    end if;
    over := public.visa_over(c.roster_name, p_give_date, public.worked_min(g.start_min, g.end_min, g.original_end_min), c.business_date, c.shift);
    if over is not null then
      raise exception 'cover_problem:%', (over || jsonb_build_object('problem', 'visa_other', 'name', c.roster_name))::text using errcode = '22023';
    end if;
  end if;
  insert into public.shift_offers (change_id, roster_name, user_id, give_date, give_shift, note)
  values (p_change, me, auth.uid(), p_give_date, case when p_give_date is null then null else p_give_shift end, nullif(btrim(coalesce(p_note, '')), ''))
  on conflict (change_id, roster_name) do update
    set status = 'offered', give_date = excluded.give_date, give_shift = excluded.give_shift, note = excluded.note, user_id = excluded.user_id
  returning id into oid;
  perform public.add_notify_event('shift_change', 'shift_changes', p_change, false, jsonb_build_object('event', 'offer', 'offer', oid));
  return oid;
end $function$;

CREATE OR REPLACE FUNCTION public.shift_coworkers(p_date date, p_shift text)
 RETURNS TABLE(roster_name text, start_min integer, end_min integer, store_mark text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select o.roster_name, o.start_min, o.end_min, o.store_mark
  from public.shift_assignments mine
  join public.shift_assignments o
    on o.business_date = mine.business_date and o.shift = mine.shift and o.store_mark = mine.store_mark
  where mine.roster_name = public.my_roster_name()
    and mine.business_date = p_date and mine.shift = p_shift and public.shift_visible(p_date)
    and o.roster_name <> mine.roster_name
    and not exists (select 1 from public.profiles t where t.is_test_account and t.roster_name = o.roster_name)
  order by o.start_min, o.roster_name
$function$;

CREATE OR REPLACE FUNCTION public.shift_leads_between(p_from date, p_to date)
 RETURNS TABLE(business_date date, shift text, roster_name text, store_mark text, is_now boolean, is_next boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
     and public.shift_visible(l.business_date)
     and (public.is_test_account() or not public.is_test_roster(l.roster_name))
   order by l.business_date, case l.shift when 'early' then 1 when 'middle' then 2 else 3 end
$function$;

CREATE OR REPLACE FUNCTION public.shift_month_imported(p_month date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$

  select (public.is_active() or public.is_visitor()) and public.shift_visible(p_month)

     and exists (select 1 from public.shift_assignments where month = p_month)

$function$;

CREATE OR REPLACE FUNCTION public.store_shift_month(p_store_mark text, p_month date)
 RETURNS TABLE(id uuid, roster_name text, business_date date, shift text, store_mark text, start_min integer, end_min integer, original_end_min integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$

  select a.id, a.roster_name, a.business_date, a.shift, a.store_mark, a.start_min, a.end_min, a.original_end_min

  from public.shift_assignments a

  where (public.is_active() or public.is_visitor())

    and a.month = p_month and a.store_mark = p_store_mark and public.shift_visible(p_month)

    and (public.is_test_account() or not public.is_test_roster(a.roster_name))

  order by a.business_date, a.start_min, a.roster_name

$function$;

CREATE OR REPLACE FUNCTION public.store_leads_between(p_from date, p_to date)
 RETURNS TABLE(business_date date, shift text, store_mark text, roster_name text, start_min integer, end_min integer, lead_role text, lead_rank smallint, manual boolean, profile_id uuid, phone text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$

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

   where (public.is_active() or public.is_visitor())

     and p_to >= p_from and p_to - p_from <= 62
     and public.shift_visible(x.business_date)

   order by x.business_date, x.shift, x.store_mark, x.start_min, x.roster_name

$function$;

CREATE OR REPLACE FUNCTION public.shift_recruits()
 RETURNS TABLE(id uuid, kind text, status text, roster_name text, business_date date, shift text, store_mark text, start_min integer, end_min integer, swap_ok boolean, offers integer, my_offer_id uuid, my_offer_status text, my_give_date date, my_give_shift text, assigned boolean, designated boolean, my_over_min integer, my_consent text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as (select public.my_roster_name() as name where public.is_active())
  select c.id, c.kind, c.status, c.roster_name, c.business_date, c.shift, c.store_mark,
         case when c.kind = 'early_leave' then c.leave_min else c.start_min end, c.end_min, c.swap_ok,
         (select count(*)::int from public.shift_offers x where x.change_id = c.id and x.status = 'offered'),
         o.id, o.status, o.give_date, o.give_shift, coalesce(c.cover_name = me.name, false),
         coalesce(c.proposed_cover = me.name, false),
         (public.visa_over(me.name, c.business_date, public.worked_min(case when c.kind = 'early_leave' then c.leave_min else c.start_min end, c.end_min)) ->> 'minutes')::int,
         case when c.proposed_cover = me.name then c.cover_consent end
  from public.shift_changes c
  cross join me
  left join public.shift_offers o on o.change_id = c.id and o.roster_name = me.name
  where me.name is not null and not c.is_test and c.roster_name <> me.name
    and public.shift_visible(c.business_date)
    and ((c.status = 'open' and c.recruit
          and public.shift_at(c.business_date, c.end_min) > now()
          and not public.works_during(me.name, c.business_date, case when c.kind = 'early_leave' then c.leave_min else c.start_min end, c.end_min))
         or ((o.id is not null or c.cover_name = me.name or c.proposed_cover = me.name) and c.business_date >= (now() at time zone 'Asia/Tokyo')::date - 1))
  order by c.business_date, c.start_min
$function$;

CREATE OR REPLACE FUNCTION public.my_duties(p_from date, p_to date)
 RETURNS TABLE(id uuid, business_date date, shift text, store_id uuid, kind text, time_mode text, start_min integer, end_min integer, method text, is_plan boolean, staff text, done boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select d.id, d.business_date, d.shift, d.store_id, d.kind, d.time_mode, d.start_min, d.end_min,
         d.method, d.is_plan, d.staff,
         case d.kind
           when 'chorei' then exists (
             select 1 from public.chorei_records c
              where c.store_id = d.store_id and c.business_date = d.business_date
                and c.shift = d.shift and c.status = 'valid'
                and c.by_test_account = public.is_test_account())
           else exists (
             select 1 from public.patrol_checks p
              where p.patroller_id = auth.uid() and p.store_id = d.store_id
                and p.business_date = d.business_date and p.shift = d.shift and p.status = 'valid')
         end
    from public.duty_assignments d
   where d.roster_name = public.my_roster_name()
     and d.business_date between p_from and p_to
     and public.shift_visible(d.business_date)
   order by d.business_date, d.start_min, d.kind
$function$;

-- changes made before the month was shown to staff are no news to them
CREATE OR REPLACE FUNCTION public.my_shift_changes(p_days integer DEFAULT 7)
 RETURNS TABLE(log_id bigint, imported_at timestamp with time zone, business_date date, shift text, kind text, before text, after text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select l.id, l.imported_at, (c ->> 'date')::date, c ->> 'shift', c ->> 'kind', c ->> 'before', c ->> 'after'
  from public.shift_import_log l
  cross join lateral jsonb_array_elements(l.changes) c
  where public.is_active()
    and l.imported_at > now() - make_interval(days => least(greatest(p_days, 1), 31))
    and c ->> 'name' = (select p.roster_name from public.profiles p where p.id = auth.uid())
    and (public.is_manager()
         or (public.shift_visible((c ->> 'date')::date)
             and l.imported_at >= public.shift_visible_from((c ->> 'date')::date)::timestamp at time zone 'Asia/Tokyo'))
  order by l.imported_at desc, 3, 4
$function$;

-- no push about a month that is not shown yet
CREATE OR REPLACE FUNCTION public.push_on_shift_import()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  today date := (now() at time zone 'Asia/Tokyo')::date;
  r record;
begin
  for r in
    select c ->> 'name' as nm, count(*)::int as n,
           jsonb_agg(jsonb_build_object('date', c ->> 'date', 'shift', c ->> 'shift', 'kind', c ->> 'kind', 'detail', coalesce(c ->> 'after', ''))
                     order by c ->> 'date', array_position(array['early', 'middle', 'late'], c ->> 'shift')) as items
    from jsonb_array_elements(new.changes) c
    where (c ->> 'date')::date >= today and today >= public.shift_visible_from((c ->> 'date')::date)
    group by 1
  loop
    perform public.queue_push(public.profile_of_roster(r.nm), 'schedule', jsonb_build_object('n', r.n, 'items', r.items), '/schedule', false,
                              'sched|' || new.id || '|' || r.nm);
  end loop;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.push_on_shift_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  d jsonb := public.change_push_data(new);
  from_min int := case when new.kind = 'early_leave' then new.leave_min else new.start_min end;
  mine jsonb;
  theirs jsonb;
  g record;
  r record;
begin
  if new.is_test or public.tokyo_today() < public.shift_visible_from(new.business_date) then
    return new;
  end if;
  if tg_op = 'INSERT' and new.status = 'open' and public.shift_at(new.business_date, new.end_min) > now() then
    if new.recruit then
      for r in
        select p.id from public.profiles p
        where p.status = 'active' and p.roster_name <> new.roster_name
          and exists (select 1 from public.push_subscriptions x where x.user_id = p.id)
          and not public.works_during(p.roster_name, new.business_date, from_min, new.end_min)
          and public.visa_over(p.roster_name, new.business_date, public.worked_min(from_min, new.end_min)) is null
      loop
        perform public.queue_push(r.id, 'recruit', d, '/absence?tab=recruit', public.shift_at(new.business_date, new.start_min) < now() + interval '24 hours',
                                  'recruit|' || new.id || '|' || r.id);
      end loop;
    end if;
    if new.proposed_cover is not null then
      perform public.queue_push(public.profile_of_roster(new.proposed_cover), 'named', d, '/absence?tab=recruit', true, 'named|' || new.id);
    end if;
  end if;
  -- the named person answered
  if tg_op = 'UPDATE' and old.cover_consent = 'pending' and new.cover_consent in ('accepted', 'declined') then
    d := d || jsonb_build_object('ok', new.cover_consent = 'accepted', 'cover', new.proposed_cover, 'note', new.cover_consent_note);
    perform public.queue_push(public.profile_of_roster(new.roster_name), 'consent', d, '/absence', true, 'consent|' || new.id);
    perform public.push_managers('mgr_change', d || jsonb_build_object('event', case when new.cover_consent = 'accepted' then 'accepted' else 'declined' end,
                                 'offer_name', new.proposed_cover), '/manager/attendance', true, 'consent|' || new.id, null);
  end if;
  if tg_op = 'UPDATE' and old.status = 'open' and new.status in ('approved', 'rejected') then
    perform public.queue_push(public.profile_of_roster(new.roster_name), 'decided', d || jsonb_build_object('ok', new.status = 'approved', 'cover', new.cover_name),
                              '/absence', false, 'decided|' || new.id);
    if new.status = 'approved' and new.cover_name is not null then
      perform public.queue_push(public.profile_of_roster(new.cover_name), 'assigned', d, '/schedule', true, 'assigned|' || new.id);
    end if;
    if new.status = 'approved' then
      -- シフトが変わりました: what the approval changes in the shift table
      mine := jsonb_build_array(jsonb_build_object('date', new.business_date, 'shift', new.shift,
        'kind', case when new.kind = 'absence' then 'removed' else 'changed' end,
        'detail', case new.kind when 'early_leave' then public.push_hm(new.start_min) || '–' || public.push_hm(new.leave_min)
                                when 'late' then public.push_hm(new.start_min + coalesce(new.late_min, 0)) || '–' || public.push_hm(new.end_min)
                                else '' end));
      theirs := '[]';
      if new.cover_name is not null then
        theirs := jsonb_build_array(jsonb_build_object('date', new.business_date, 'shift', new.shift, 'kind', 'added',
          'detail', public.push_hm(from_min) || '–' || public.push_hm(new.end_min)));
        if new.give_date is not null then
          select a.start_min, a.end_min into g from public.shift_assignments a
          where a.roster_name = new.cover_name and a.business_date = new.give_date and a.shift = new.give_shift;
          mine := mine || jsonb_build_array(jsonb_build_object('date', new.give_date, 'shift', new.give_shift, 'kind', 'added',
            'detail', case when g.start_min is null then '' else public.push_hm(g.start_min) || '–' || public.push_hm(g.end_min) end));
          theirs := theirs || jsonb_build_array(jsonb_build_object('date', new.give_date, 'shift', new.give_shift, 'kind', 'removed', 'detail', ''));
        end if;
        perform public.queue_push(public.profile_of_roster(new.cover_name), 'schedule', jsonb_build_object('n', jsonb_array_length(theirs), 'items', theirs),
                                  '/schedule', false, 'sched-c|' || new.id);
      end if;
      perform public.queue_push(public.profile_of_roster(new.roster_name), 'schedule', jsonb_build_object('n', jsonb_array_length(mine), 'items', mine),
                                '/schedule', false, 'sched-r|' || new.id);
    end if;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.notify_on_shift_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  by_manager boolean := auth.uid() is not null and auth.uid() <> new.user_id;
begin
  if public.is_test_profile(new.user_id) or current_setting('app.quiet_notify', true) = 'on' then
    return new;
  end if;
  if by_manager then
    perform public.add_notify_event('edit', 'shift_requests', new.id, false, jsonb_build_object('action', 'update'));
  else
    perform public.add_notify_event('shift_request', 'shift_requests', new.id, false,
      jsonb_build_object('first', tg_op = 'INSERT'), 'shift_request:' || new.id);
  end if;
  return new;
end $function$;

-- シフト希望 collected outside the app. No policies: only SQL / the claim function touch it.
create table public.shift_request_imports (
  id uuid primary key default gen_random_uuid(),
  month date not null check (extract(day from month) = 1),
  form_name text not null,
  emails text[] not null default '{}',
  roster_name text,
  shifts text[] not null check (shifts <@ array['early', 'middle', 'late'] and cardinality(shifts) > 0),
  days jsonb not null default '{}',
  answers jsonb not null default '{}',
  submitted_at timestamptz not null,
  claimed_by uuid references public.profiles (id) on delete set null,
  claimed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (month, form_name)
);
alter table public.shift_request_imports enable row level security;
revoke all on public.shift_request_imports from anon, authenticated;

-- Gives a waiting request to the active account with the same e-mail, else the same shift-table name.
-- A request already sent in the app is never replaced. No mails.
create function public.claim_shift_request_imports(p_user uuid default null)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  n int := 0;
  quiet text := coalesce(current_setting('app.quiet_notify', true), '');
begin
  perform set_config('app.quiet_notify', 'on', true);
  for r in
    select distinct on (i.id) i.*, p.id as uid
    from public.shift_request_imports i
    join public.profiles p on p.status = 'active' and not p.is_test_account
    join auth.users u on u.id = p.id
    where i.claimed_at is null and (p_user is null or p.id = p_user)
      and (lower(u.email) = any (i.emails) or p.roster_name = i.roster_name)
    order by i.id, (lower(u.email) = any (i.emails)) desc
  loop
    insert into public.shift_requests (user_id, month, shifts, days, answers, submitted_at, created_at, updated_at)
    values (r.uid, r.month, r.shifts, r.days, r.answers, r.submitted_at, r.submitted_at, r.submitted_at)
    on conflict (user_id, month) do nothing;
    update public.shift_request_imports set claimed_by = r.uid, claimed_at = now() where id = r.id;
    n := n + 1;
  end loop;
  perform set_config('app.quiet_notify', quiet, true);
  return n;
end $$;
revoke execute on function public.claim_shift_request_imports(uuid) from public, anon, authenticated;

create function public.claim_imports_on_profile()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'active' and not new.is_test_account
     and exists (select 1 from public.shift_request_imports where claimed_at is null) then
    perform public.claim_shift_request_imports(new.id);
  end if;
  return new;
end $$;
revoke execute on function public.claim_imports_on_profile() from public, anon, authenticated;
create trigger profiles_claim_shift_requests after insert or update of status, roster_name on public.profiles
  for each row execute function public.claim_imports_on_profile();
