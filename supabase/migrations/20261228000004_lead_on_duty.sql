-- 当番の責任者 / サブ責任者 (owner, 2026-12-28; B1–B3 of the permission review). Only while the person is on duty:
--   B1. sees the クレーム・事故 of the running shift: a short version from lead_shift_info(), never the record itself
--       (no customer name / phone, no photos, no injured person); phone numbers written in the text are masked.
--   B2. sees who is absent / late / leaves early in that shift (and from 3 hours before in the next one, when they lead it),
--       without the reason; gets a notification. Deciding stays with 管理者.
--   B3. 本部への連絡 still open when the shift changes → the next lead is told; answers of 金龍本部 reach the lead on duty too.
--   Not confirmed in time → 管理者 are told as well (not for test reports).
-- Same rule as before: src/domain/storeLeads.ts shiftDuty() and store_lead_ids() must change together.

/** Accounts of the 責任者 and the サブ責任者 on duty at p_at (0–2). */
create function public.store_lead_ids(p_at timestamptz default now()) returns setof uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  s record;
  m int;
  head record;
  sub record;
begin
  select * into s from public.current_slot(p_at);
  m := floor(extract(epoch from (p_at at time zone 'Asia/Tokyo') - s.business_date::timestamp) / 60);

  select o.person_name as name, o.store_mark as store, o.profile_id as pid into head
    from public.lead_overrides o where o.business_date = s.business_date and o.shift = s.shift and o.lead_role = 'chief';
  if not found then
    select a.roster_name as name, a.store_mark as store, null::uuid as pid into head
      from public.shift_assignments a join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
     where a.business_date = s.business_date and a.shift = s.shift and a.start_min <= m and a.end_min > m
       and not public.is_test_roster(a.roster_name)
     order by (r.lead_role = 'chief') desc, coalesce(r.lead_rank, 999), a.start_min, a.roster_name limit 1;
  end if;

  select o.person_name as name, o.profile_id as pid into sub
    from public.lead_overrides o
   where o.business_date = s.business_date and o.shift = s.shift and o.lead_role = 'sub'
     and o.store_mark is distinct from head.store and o.person_name is distinct from head.name;
  if not found then
    select a.roster_name as name, null::uuid as pid into sub
      from public.shift_assignments a join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
     where a.business_date = s.business_date and a.shift = s.shift and a.start_min <= m and a.end_min > m
       and a.store_mark in ('①', '⑤') and a.store_mark is distinct from head.store and a.roster_name is distinct from head.name
       and not public.is_test_roster(a.roster_name)
     order by (r.lead_role = 'sub') desc, coalesce(r.lead_rank, 999), a.start_min, a.roster_name limit 1;
  end if;

  return query select p.id from public.profiles p
    where p.status = 'active' and (p.id in (head.pid, sub.pid) or p.roster_name in (head.name, sub.name));
end $$;
revoke execute on function public.store_lead_ids(timestamptz) from public, anon, authenticated;

create or replace function public.is_store_lead_at(p_at timestamptz default now()) returns boolean
language sql stable security definer set search_path = ''
as $$ select public.is_active() and auth.uid() in (select public.store_lead_ids(p_at)) $$;

/** When a shift starts (7:00 / 17:00 / 23:00 of its business date). */
create function public.shift_start(p_date date, p_shift text) returns timestamptz
language sql stable set search_path = ''
as $$ select public.shift_at(p_date, case p_shift when 'early' then 420 when 'middle' then 1020 else 1380 end) $$;

create function public.mask_phones(p_text text) returns text
language sql immutable set search_path = ''
as $$ select regexp_replace(p_text, '(?<![0-9０-９])[0０][0-9０-９]{1,4}[-ー－ 　]?[0-9０-９]{1,4}[-ー－ 　]?[0-9０-９]{3,4}(?![0-9０-９])', '（電話番号は非表示）', 'g') $$;

/** Absent / late / leaving early in one shift, without reason and notes. */
create function public.lead_changes(p_date date, p_shift text) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.roster_name, 'kind', c.kind, 'store_mark', c.store_mark, 'start_min', c.start_min,
           'end_min', c.end_min, 'late_min', c.late_min, 'leave_min', c.leave_min, 'status', c.status, 'cover', c.cover_name) order by c.start_min, c.roster_name), '[]')
    from public.shift_changes c
   where c.business_date = p_date and c.shift = p_shift and c.status in ('open', 'approved') and not c.is_test
$$;
revoke execute on function public.lead_changes(date, text) from public, anon, authenticated;

/** ホーム of the lead on duty. null = nothing to show (not on duty now and not the lead of the shift starting within 3 hours). */
create function public.lead_shift_info() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  cur record;
  nxt record;
  nxt_at timestamptz;
  res jsonb;
begin
  if not public.is_active() or public.is_test_account() then
    return null;
  end if;
  select * into cur from public.current_slot();
  if public.is_store_lead_at() then
    res := jsonb_build_object('now', jsonb_build_object('date', cur.business_date, 'shift', cur.shift,
      'changes', public.lead_changes(cur.business_date, cur.shift),
      -- 設備の故障 is on ホーム for everybody already
      'incidents', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'store_id', i.store_id, 'occurred_at', i.occurred_at,
          'description', public.mask_phones(i.description), 'action', public.mask_phones(i.action_taken), 'reporter', i.reporter_name,
          'state', i.wf_state) order by i.occurred_at desc), '[]')
        from public.incidents i
       where i.business_date = cur.business_date and i.shift = cur.shift and i.kind <> 'equipment' and not i.by_test_account
         and i.wf_state is distinct from 'cancelled')));
  end if;
  nxt_at := public.shift_start(case cur.shift when 'late' then cur.business_date + 1 else cur.business_date end,
                               case cur.shift when 'early' then 'middle' when 'middle' then 'late' else 'early' end);
  if nxt_at <= now() + interval '3 hours' and public.is_store_lead_at(nxt_at) then
    select * into nxt from public.current_slot(nxt_at);
    res := coalesce(res, '{}') || jsonb_build_object('next', jsonb_build_object('date', nxt.business_date, 'shift', nxt.shift,
      'changes', public.lead_changes(nxt.business_date, nxt.shift)));
  end if;
  return res;
end $$;
revoke execute on function public.lead_shift_info() from public, anon;
grant execute on function public.lead_shift_info() to authenticated;

-- ---------------------------------------------------------------------------
-- notifications (管理者 have their own, so only leads with staff rights are told here)
-- ---------------------------------------------------------------------------
alter table public.push_queue drop constraint if exists push_queue_kind_check;
alter table public.push_queue add constraint push_queue_kind_check check (kind in (
  'test', 'recruit', 'named', 'decided', 'assigned', 'upload', 'mgr_change', 'mgr_incident', 'mgr_signup',
  'consent', 'schedule', 'comment', 'shift_request', 'inc_step', 'lost_step', 'chat',
  'open_shift', 'open_decided', 'mgr_open', 'hq_report', 'lead_incident', 'lead_change'));

create function public.push_leads(p_at timestamptz, p_kind text, p_data jsonb, p_url text, p_urgent boolean, p_key text, p_skip uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  u uuid;
begin
  for u in
    select p.id from public.profiles p
     where p.id in (select public.store_lead_ids(p_at)) and p.role = 'staff' and p.id is distinct from p_skip
  loop
    perform public.queue_push(u, p_kind, p_data, p_url, p_urgent, p_key || '|' || u);
  end loop;
end $$;
revoke execute on function public.push_leads(timestamptz, text, jsonb, text, boolean, text, uuid) from public, anon, authenticated;

create function public.push_lead_incident() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not new.by_test_account and exists (select 1 from public.current_slot() s where s.business_date = new.business_date and s.shift = new.shift) then
    perform public.push_leads(now(), 'lead_incident',
      jsonb_build_object('kind', new.kind, 'store', (select s.name_ja from public.stores s where s.id = new.store_id)),
      case when new.kind = 'equipment' then '/incident?tab=wf&open=' || new.id else '/' end, true, 'lead_inc|' || new.id, new.reporter_id);
  end if;
  return new;
end $$;
create trigger incidents_push_lead after insert on public.incidents for each row execute function public.push_lead_incident();

/** Reported, or approved with a replacement: for the shift running now or starting within 3 hours. */
create function public.push_lead_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  starts timestamptz := public.shift_start(new.business_date, new.shift);
  at timestamptz;
begin
  if new.is_test or (tg_op = 'UPDATE' and not (old.status = 'open' and new.status = 'approved' and new.cover_name is not null)) then
    return new;
  end if;
  if exists (select 1 from public.current_slot() s where s.business_date = new.business_date and s.shift = new.shift) then
    at := now();
  elsif starts > now() and starts <= now() + interval '3 hours' then
    at := starts;
  else
    return new;
  end if;
  perform public.push_leads(at, 'lead_change',
    public.change_push_data(new) || jsonb_build_object('from', new.start_min, 'cover', new.cover_name,
      'store', (select s.name_ja from public.stores s where s.id = new.store_id)),
    '/', true, 'lead_chg|' || new.id || '|' || new.status, public.profile_of_roster(new.roster_name));
  return new;
end $$;
create trigger shift_changes_push_lead after insert or update of status on public.shift_changes for each row execute function public.push_lead_change();

create or replace function public.hq_report_push(p_id uuid, p_event text, p_body text, p_actor text, p_from text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.hq_reports;
  d jsonb;
  u uuid;
begin
  select * into r from public.hq_reports where id = p_id;
  d := jsonb_build_object('event', p_event, 'kind', r.kind, 'no', r.report_no, 'urgent', r.urgent, 'test', r.is_test, 'actor', p_actor,
                          'store', (select s.name_ja from public.stores s where s.id = r.store_id), 'body', left(coalesce(p_body, ''), 120));
  for u in
    select p.id from public.profiles p
     where p.id is distinct from auth.uid()
       and case
         when p_event = 'remind' then p.status = 'active' and (p.id = r.created_by or (p.role in ('manager', 'admin') and not r.is_test))
         when p_from = 'store' then p.status = 'visitor' or (p_event = 'new' and p.status = 'active' and p.role in ('manager', 'admin') and not r.is_test)
         else p.status = 'active' and (p.id = r.created_by
                or exists (select 1 from public.hq_report_messages m where m.report_id = r.id and m.side = 'store' and m.author_id = p.id)
                or (not r.is_test and p.role = 'staff' and p.id in (select public.store_lead_ids())))
       end
  loop
    perform public.queue_push(u, 'hq_report', d, '/hq-reports?open=' || r.id, r.urgent or p_event = 'remind');
  end loop;
end $$;

/** Cron, every 5 minutes: not confirmed in time → sender + 管理者 once; the shift changed → the new lead once per shift (2 days). */
create or replace function public.remind_hq_reports() returns int
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  s record;
  n int := 0;
begin
  for r in
    update public.hq_reports set reminded_at = now()
     where status = 'open' and reminded_at is null and created_at < now() - case when urgent then interval '10 minutes' else interval '30 minutes' end
    returning id, body
  loop
    perform public.hq_report_push(r.id, 'remind', r.body, null, 'hq');
    n := n + 1;
  end loop;
  select * into s from public.current_slot();
  for r in
    select h.*, st.name_ja from public.hq_reports h join public.stores st on st.id = h.store_id
     where h.status <> 'closed' and not h.is_test and h.created_at > now() - interval '48 hours'
       and h.created_at < public.shift_start(s.business_date, s.shift)
  loop
    perform public.push_leads(now(), 'hq_report',
      jsonb_build_object('event', 'handover', 'kind', r.kind, 'no', r.report_no, 'store', r.name_ja, 'body', left(r.body, 120)),
      '/hq-reports?open=' || r.id, r.urgent, 'hq_next|' || r.id || '|' || s.business_date || s.shift, r.created_by);
  end loop;
  return n;
end $$;
