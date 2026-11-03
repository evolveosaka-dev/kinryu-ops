-- 留学・家族滞在の週28時間 = 実働時間 (2026-11-03, owner): shift length minus the break of the shift workbook's
-- sheet 勤務時間リスト (the payroll uses the same list). Before: end − start (拘束時間).
-- public.worked_min = src/domain/breaks.ts workedMin (BREAK_LIST, parity checked by src/domain/breaks.test.ts).
-- Not in the list (勤務延長, 早退, other cells): the larger of the listed break of start – original end and the legal
-- minimum (労基法34条: > 6 h 45 min, > 8 h 60 min). The functions below are the live definitions with only the
-- minutes changed to worked minutes; visa_over's p_add is now worked minutes.

create or replace function public.worked_min(p_start int, p_end int, p_original_end int default null)
returns int
language sql immutable set search_path = ''
as $$
  with list (s, e, w) as (values
    (420, 660, 225),
    (420, 720, 285),
    (420, 810, 345),
    (420, 840, 375),
    (420, 1020, 525),
    (420, 1050, 555),
    (540, 1020, 420),
    (540, 1050, 450),
    (660, 1020, 315),
    (660, 1050, 345),
    (810, 1020, 195),
    (810, 1050, 225),
    (840, 1020, 165),
    (1020, 1260, 225),
    (1020, 1380, 315),
    (1050, 1380, 285),
    (1080, 1380, 255),
    (1260, 1860, 525),
    (1320, 1740, 360),
    (1320, 1860, 465),
    (1380, 1740, 315),
    (1380, 1860, 420)
  )
  select coalesce(
    (select l.w from list l where l.s = p_start and l.e = p_end),
    (p_end - p_start) - least(p_end - p_start, greatest(
      coalesce((select l.e - l.s - l.w from list l where l.s = p_start and l.e = p_original_end), 0),
      case when p_end - p_start > 480 then 60 when p_end - p_start > 360 then 45 else 0 end)))
$$;
grant execute on function public.worked_min(int, int, int) to authenticated;

-- visa_hour_windows
CREATE OR REPLACE FUNCTION public.visa_hour_windows(p_from date, p_to date)
 RETURNS TABLE(roster_name text, visa text, window_from date, window_to date, minutes integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select l.roster_name, l.visa, d::date, d::date + 6,
    (select coalesce(sum(public.worked_min(a.start_min, a.end_min, a.original_end_min)), 0)::int from public.shift_assignments a
      where a.roster_name = l.roster_name and a.business_date between d::date and d::date + 6)
  from public.staff_limits l
  cross join generate_series(p_from, p_to, interval '1 day') d
  where l.visa is not null and (public.is_manager() or auth.uid() is null)
  order by l.roster_name, d
$function$;

-- visa_over
CREATE OR REPLACE FUNCTION public.visa_over(p_name text, p_date date, p_add integer, p_drop_date date DEFAULT NULL::date, p_drop_shift text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  best int := -1;
  best_from date;
  m int;
  f date;
begin
  if not exists (select 1 from public.staff_limits l where l.roster_name = p_name and l.visa is not null) then
    return null;
  end if;
  for k in 0..6 loop
    f := p_date - k;
    select coalesce(sum(public.worked_min(a.start_min, a.end_min, a.original_end_min)), 0)::int + coalesce(p_add, 0) into m
    from public.shift_assignments a
    where a.roster_name = p_name and a.business_date between f and f + 6
      and not (p_drop_date is not null and a.business_date = p_drop_date and a.shift = p_drop_shift);
    if m > best then
      best := m;
      best_from := f;
    end if;
  end loop;
  if best > 1680 then
    return jsonb_build_object('minutes', best, 'from', best_from, 'to', best_from + 6);
  end if;
  return null;
end $function$;

-- cover_problem
CREATE OR REPLACE FUNCTION public.cover_problem(p_name text, p_requester text, p_date date, p_from integer, p_to integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  over jsonb;
begin
  if p_name = p_requester then
    return jsonb_build_object('problem', 'self', 'name', p_name);
  end if;
  if not exists (select 1 from public.staff_roster r where r.name = p_name and r.active) then
    return jsonb_build_object('problem', 'unknown', 'name', p_name);
  end if;
  if public.works_during(p_name, p_date, p_from, p_to) then
    return jsonb_build_object('problem', 'busy', 'name', p_name);
  end if;
  over := public.visa_over(p_name, p_date, public.worked_min(p_from, p_to));
  if over is not null then
    return over || jsonb_build_object('problem', 'visa', 'name', p_name);
  end if;
  return null;
end $function$;

-- offer_shift_cover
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
  if not found or c.status <> 'open' or not c.recruit or c.roster_name = me or c.is_test then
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
    select * into g from public.shift_assignments where roster_name = me and business_date = p_give_date and shift = p_give_shift;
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

-- decide_shift_change
CREATE OR REPLACE FUNCTION public.decide_shift_change(p_id uuid, p_approve boolean, p_offer uuid DEFAULT NULL::uuid, p_cover text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.shift_changes;
  o public.shift_offers;
  cover text := nullif(btrim(coalesce(p_cover, '')), '');
  over jsonb;
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  select * into c from public.shift_changes where id = p_id for update;
  if not found or c.status <> 'open' then
    raise exception 'not open' using errcode = '22023';
  end if;
  -- 指名: the named person answers first (only rows reported after 2026-10-18 carry cover_consent)
  if p_approve and c.cover_consent = 'pending' then
    raise exception 'waiting for the named person' using errcode = '22023';
  end if;
  if not p_approve then
    update public.shift_changes set status = 'rejected', decided_by = auth.uid(), decided_at = now(), manager_note = nullif(btrim(coalesce(p_note, '')), '') where id = p_id;
    update public.shift_offers set status = 'declined' where change_id = p_id and status = 'offered';
    return;
  end if;
  if p_offer is not null then
    select * into o from public.shift_offers where id = p_offer and change_id = p_id and status = 'offered';
    if not found then
      raise exception 'no such offer' using errcode = '22023';
    end if;
    cover := o.roster_name;
  end if;
  if cover is not null and cover = c.proposed_cover and c.cover_consent = 'declined' then
    raise exception 'the named person declined' using errcode = '22023';
  end if;
  if cover is not null then
    if c.kind = 'late' then
      raise exception 'no replacement for a late report' using errcode = '22023';
    end if;
    if cover = c.roster_name or exists (select 1 from public.shift_assignments x where x.business_date = c.business_date and x.shift = c.shift and x.roster_name = cover) then
      raise exception 'already works that shift' using errcode = '22023';
    end if;
    -- 留学 / 家族滞在: 28 hours in any 7 days, also for the reporter receiving a swapped shift
    over := public.visa_over(cover, c.business_date, public.worked_min(case when c.kind = 'early_leave' then c.leave_min else c.start_min end, c.end_min), o.give_date, o.give_shift);
    if over is not null then
      raise exception 'cover_problem:%', (over || jsonb_build_object('problem', 'visa', 'name', cover))::text using errcode = '22023';
    end if;
    if o.give_date is not null then
      over := public.visa_over(c.roster_name, o.give_date,
        (select public.worked_min(g.start_min, g.end_min, g.original_end_min) from public.shift_assignments g where g.roster_name = cover and g.business_date = o.give_date and g.shift = o.give_shift),
        c.business_date, c.shift);
      if over is not null then
        raise exception 'cover_problem:%', (over || jsonb_build_object('problem', 'visa_other', 'name', c.roster_name))::text using errcode = '22023';
      end if;
    end if;
  end if;
  update public.shift_changes
  set status = 'approved', decided_by = auth.uid(), decided_at = now(), manager_note = nullif(btrim(coalesce(p_note, '')), ''),
      cover_name = cover, cover_offer_id = o.id, give_date = o.give_date, give_shift = o.give_shift
  where id = p_id;
  update public.shift_offers set status = case when id = o.id then 'accepted' else 'declined' end where change_id = p_id and status = 'offered';
  perform public.apply_shift_change(p_id);
  perform public.check_visa_hours();
end $function$;

-- shift_recruits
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
    and ((c.status = 'open' and c.recruit
          and public.shift_at(c.business_date, c.end_min) > now()
          and not public.works_during(me.name, c.business_date, case when c.kind = 'early_leave' then c.leave_min else c.start_min end, c.end_min))
         or ((o.id is not null or c.cover_name = me.name or c.proposed_cover = me.name) and c.business_date >= (now() at time zone 'Asia/Tokyo')::date - 1))
  order by c.business_date, c.start_min
$function$;

-- push_on_shift_change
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
  if new.is_test then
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
