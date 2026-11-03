-- 留学・家族滞在の週28時間: how a week is counted (2026-11-03, owner chose Monday–Sunday, switchable back).
-- app_kv 'visa_week_mode' = 'monday' (each Monday–Sunday week, default) | 'rolling' (any 7 days in a row — the reading of
-- 入管 「どの曜日から1週の起算をした場合でも」, used until now). Only a システム管理者 switches it (set_visa_week_mode).
-- visa_hour_windows / visa_over / check_visa_hours follow it; the app reads visa_week_mode() (VisaWeekMode in
-- src/domain/shiftChange.ts). Idempotent: functions are create or replace, the setting is inserted only once.

insert into public.app_kv (key, value) values ('visa_week_mode', 'monday') on conflict (key) do nothing;

create or replace function public.visa_week_mode() returns text
language sql stable security definer set search_path = ''
as $$ select coalesce((select k.value from public.app_kv k where k.key = 'visa_week_mode'), 'monday') $$;
revoke execute on function public.visa_week_mode() from public, anon;
grant execute on function public.visa_week_mode() to authenticated;

create or replace function public.set_visa_week_mode(p_mode text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() or public.is_test_account() then
    raise exception 'system admins only' using errcode = '42501';
  end if;
  if p_mode not in ('monday', 'rolling') then
    raise exception 'invalid_mode' using errcode = '22023';
  end if;
  insert into public.app_kv (key, value, updated_at) values ('visa_week_mode', p_mode, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  perform public.check_visa_hours();
end $$;
revoke execute on function public.set_visa_week_mode(text) from public, anon;
grant execute on function public.set_visa_week_mode(text) to authenticated;

/** Worked minutes of each counted week starting between p_from and p_to (monday: the Mondays from the week of p_from). */
create or replace function public.visa_hour_windows(p_from date, p_to date)
returns table (roster_name text, visa text, window_from date, window_to date, minutes int)
language sql stable security definer set search_path = ''
as $$
  with m as (select public.visa_week_mode() = 'monday' as monday)
  select l.roster_name, l.visa, d::date, d::date + 6,
    (select coalesce(sum(public.worked_min(a.start_min, a.end_min, a.original_end_min)), 0)::int from public.shift_assignments a
      where a.roster_name = l.roster_name and a.business_date between d::date and d::date + 6)
  from public.staff_limits l
  cross join m
  cross join generate_series(
    case when m.monday then p_from - (extract(isodow from p_from)::int - 1) else p_from end,
    p_to,
    case when m.monday then interval '7 days' else interval '1 day' end) d
  where l.visa is not null and (public.is_manager() or auth.uid() is null)
  order by l.roster_name, d
$$;

/** The worst counted week containing p_date (monday: its Monday–Sunday week; rolling: the 7 windows) when over 28 h. */
create or replace function public.visa_over(p_name text, p_date date, p_add integer, p_drop_date date default null, p_drop_shift text default null)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  best int := -1;
  best_from date;
  m int;
  f date;
  monday boolean := public.visa_week_mode() = 'monday';
begin
  if not exists (select 1 from public.staff_limits l where l.roster_name = p_name and l.visa is not null) then
    return null;
  end if;
  for k in 0..(case when monday then 0 else 6 end) loop
    f := case when monday then p_date - (extract(isodow from p_date)::int - 1) else p_date - k end;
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
end $$;

/** Runs = consecutive counted weeks over 28 h (next day for rolling, next Monday for monday); one mail per run. */
create or replace function public.check_visa_hours() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  n int := 0;
  today date := (now() at time zone 'Asia/Tokyo')::date;
  step int := case when public.visa_week_mode() = 'monday' then 7 else 1 end;
begin
  for r in
    with w as (select * from public.visa_hour_windows(today - 6, today + 42) where minutes > 1680),
    runs as (select w.*, w.window_from - step * (row_number() over (partition by w.roster_name order by w.window_from))::int as grp from w)
    select roster_name, visa, min(window_from) as run_from, max(window_to) as run_to, max(minutes) as max_min
    from runs group by roster_name, visa, grp
  loop
    if exists (select 1 from public.alert_log a
               where a.kind = 'visa_hours' and split_part(a.key, '|', 2) = r.roster_name
                 and split_part(a.key, '|', 3)::date between r.run_from - 1 and r.run_to) then
      insert into public.alert_log (kind, key) values ('visa_hours', format('visa28|%s|%s', r.roster_name, r.run_from)) on conflict (key) do nothing;
      continue;
    end if;
    insert into public.alert_log (kind, key) values ('visa_hours', format('visa28|%s|%s', r.roster_name, r.run_from)) on conflict (key) do nothing;
    perform public.add_notify_event('visa_hours', 'staff_limits', (select l.id from public.staff_limits l where l.roster_name = r.roster_name), true,
      jsonb_build_object('roster_name', r.roster_name, 'visa', r.visa, 'from', r.run_from, 'to', r.run_to, 'minutes', r.max_min,
        'mode', public.visa_week_mode()));
    n := n + 1;
  end loop;
  return n;
end $$;
