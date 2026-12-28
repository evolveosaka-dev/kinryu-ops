-- Messages from 金龍本部 (owner, 2026-12-28): when 本部 does not want to phone, it writes to the 責任者 of a shift (now / next)
-- or to all 管理者. Same threads, answers and screens as 本部への連絡 (hq_reports), the other way round:
--   * to_role 'lead'    → the 責任者 of that shift (slot_date × slot_shift); a hand-over inside the shift → also the one on duty now.
--     No account or notifications off → 管理者 are notified instead.
--   * to_role 'manager' → every 管理者.
--   * All 管理者 and all 金龍本部 accounts read every thread; other staff (サブ責任者 too) only the threads they were sent.
--   * Our side confirms / answers (name shown), so 確認しました belongs to the store side here.
--   * Sent by the demo account → is_test: no 責任者 sees it, only システム管理者 are notified.
-- store_chief_at() = the 責任者 part of store_lead_ids() and of shiftDuty() in src/domain/storeLeads.ts: change them together.

alter table public.hq_reports alter column store_id drop not null;
alter table public.hq_reports alter column kind drop not null;
alter table public.hq_reports add column to_role text check (to_role in ('lead', 'manager'));
alter table public.hq_reports add column slot_date date;
alter table public.hq_reports add column slot_shift text check (slot_shift in ('early', 'middle', 'late'));
alter table public.hq_reports add column lead_id uuid references public.profiles (id) on delete set null;
alter table public.hq_reports add column lead_name text;
alter table public.hq_reports add constraint hq_reports_direction check (
  case when to_role is null then store_id is not null and kind is not null and slot_date is null
       else store_id is null and kind is null and incident_id is null and (to_role = 'lead') = (slot_date is not null and slot_shift is not null and lead_name is not null) end);

/** The 責任者 of both stores at p_at: name + account (null = no account). No row = nobody. */
create function public.store_chief_at(p_at timestamptz default now()) returns table (name text, profile_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  s record;
  m int;
  head record;
begin
  select * into s from public.current_slot(p_at);
  m := floor(extract(epoch from (p_at at time zone 'Asia/Tokyo') - s.business_date::timestamp) / 60);
  select o.person_name as name, o.profile_id as pid into head
    from public.lead_overrides o where o.business_date = s.business_date and o.shift = s.shift and o.lead_role = 'chief';
  if not found then
    select a.roster_name as name, null::uuid as pid into head
      from public.shift_assignments a join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
     where a.business_date = s.business_date and a.shift = s.shift and a.start_min <= m and a.end_min > m
       and not public.is_test_roster(a.roster_name)
     order by (r.lead_role = 'chief') desc, coalesce(r.lead_rank, 999), a.start_min, a.roster_name limit 1;
    if not found then
      return;
    end if;
  end if;
  return query select head.name::text, (select p.id from public.profiles p
    where p.status = 'active' and not p.is_test_account and (p.id = head.pid or p.roster_name = head.name) order by (p.id = head.pid) desc nulls last limit 1);
end $$;
revoke execute on function public.store_chief_at(timestamptz) from public, anon, authenticated;

/** Was this message for the signed-in 責任者? (the addressee, or the 責任者 on duty now while that shift runs) */
create function public.hq_message_mine(p_lead uuid, p_date date, p_shift text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.is_active() and (p_lead is not distinct from auth.uid()
      or (exists (select 1 from public.current_slot() s where s.business_date = p_date and s.shift = p_shift)
          and exists (select 1 from public.store_chief_at() c where c.profile_id = auth.uid())))
$$;
revoke execute on function public.hq_message_mine(uuid, date, text) from public, anon;
grant execute on function public.hq_message_mine(uuid, date, text) to authenticated;

create or replace function public.hq_report_side(p_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when public.is_visitor() then 'hq'
    when public.is_manager() then 'store'
    when public.is_active() and r.created_by = auth.uid() then 'store'
    when r.to_role = 'lead' and not r.is_test and public.hq_message_mine(r.lead_id, r.slot_date, r.slot_shift) then 'store'
    when r.to_role is null and (r.status <> 'closed' or r.created_at > now() - interval '7 days') and public.is_store_lead_at() then 'store'
  end from public.hq_reports r where r.id = p_id
$$;

drop policy hq_reports_select on public.hq_reports;
create policy hq_reports_select on public.hq_reports for select to authenticated
  using ((select public.hq_can_edit()) or ((select public.is_active()) and created_by = auth.uid())
         or (to_role is null and (status <> 'closed' or created_at > now() - interval '7 days') and (select public.is_store_lead_at()))
         or (to_role = 'lead' and not is_test and public.hq_message_mine(lead_id, slot_date, slot_shift)));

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
  if r.to_role is not null then
    d := d || jsonb_build_object('msg', true, 'body', left(coalesce(p_body, r.body), 120));
    for u in
      select p.id from public.profiles p
       where p.id is distinct from auth.uid()
         and case
           when p_from = 'store' then p.status = 'visitor' and (case when r.is_test then p.id = r.created_by else not p.is_test_account end)
           when p.status <> 'active' or p.is_test_account then false
           when exists (select 1 from public.hq_report_messages m where m.report_id = r.id and m.side = 'store' and m.author_id = p.id) then true
           when r.is_test then p.role = 'admin'
           when p.role in ('manager', 'admin') and r.to_role = 'manager' then true
           when r.to_role = 'manager' then false
           else p.id = r.lead_id
             or (exists (select 1 from public.current_slot() s where s.business_date = r.slot_date and s.shift = r.slot_shift)
                 and p.id = (select c.profile_id from public.store_chief_at() c))
             or (p.role in ('manager', 'admin') and not exists (select 1 from public.push_subscriptions x where x.user_id = r.lead_id))
         end
    loop
      perform public.queue_push(u, 'hq_report', d, '/hq-reports?open=' || r.id, p_event = 'new');
    end loop;
    return;
  end if;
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

create or replace function public.act_hq_report(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  side text := public.hq_report_lock(p_id);
  st text := (select status from public.hq_reports where id = p_id);
  me text := public.my_shown_name();
begin
  if p_action is null or p_action not in ('confirmed', 'closed', 'reopened') then
    raise exception 'bad action' using errcode = '22023';
  end if;
  -- the side that was written to confirms
  if p_action = 'confirmed' and side <> (select case when r.to_role is null then 'hq' else 'store' end from public.hq_reports r where r.id = p_id) then
    raise exception '金龍本部 only' using errcode = '42501';
  end if;
  if (p_action = 'confirmed' and st <> 'open') or (p_action = 'closed' and st = 'closed') or (p_action = 'reopened' and st <> 'closed') then
    return;
  end if;
  update public.hq_reports
     set status = case p_action when 'closed' then 'closed' when 'reopened' then case when confirmed_at is null then 'open' else 'confirmed' end else 'confirmed' end,
         confirmed_at = case when p_action = 'confirmed' then now() else confirmed_at end,
         confirmed_name = case when p_action = 'confirmed' then me else confirmed_name end,
         closed_at = case when p_action = 'closed' then now() end
   where id = p_id;
  insert into public.hq_report_messages (report_id, author_id, author_name, side, event) values (p_id, auth.uid(), me, side, p_action);
  perform public.hq_report_push(p_id, p_action, null, me, side);
end $$;

create or replace function public.reply_hq_report(p_id uuid, p_body text, p_original text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  side text := public.hq_report_lock(p_id);
  st text := (select status from public.hq_reports where id = p_id);
  me text := public.my_shown_name();
begin
  if st = 'closed' then
    raise exception 'closed' using errcode = '23514';
  end if;
  if st = 'open' and side = (select case when r.to_role is null then 'hq' else 'store' end from public.hq_reports r where r.id = p_id) then
    update public.hq_reports set status = 'confirmed', confirmed_at = now(), confirmed_name = me where id = p_id;
    insert into public.hq_report_messages (report_id, author_id, author_name, side, event) values (p_id, auth.uid(), me, side, 'confirmed');
  end if;
  insert into public.hq_report_messages (report_id, author_id, author_name, side, body, original_text) values (p_id, auth.uid(), me, side, btrim(p_body), p_original);
  perform public.hq_report_push(p_id, 'reply', p_body, me, side);
end $$;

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
     where to_role is null and status = 'open' and reminded_at is null and created_at < now() - case when urgent then interval '10 minutes' else interval '30 minutes' end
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

/** Whom 金龍本部 can write to: the 責任者 now and at the start of the next shift, and the 管理者. */
create function public.hq_message_targets() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  cur record;
  nxt record;
  at timestamptz;
  res jsonb;
begin
  if not public.is_visitor() then
    return null;
  end if;
  select * into cur from public.current_slot();
  at := public.shift_start(case cur.shift when 'late' then cur.business_date + 1 else cur.business_date end,
                           case cur.shift when 'early' then 'middle' when 'middle' then 'late' else 'early' end);
  select * into nxt from public.current_slot(at);
  select jsonb_build_object('test', public.is_test_account(),
    'managers', count(*), 'managers_push', count(*) filter (where exists (select 1 from public.push_subscriptions x where x.user_id = p.id))) into res
    from public.profiles p where p.status = 'active' and p.role in ('manager', 'admin') and not p.is_test_account;
  return res || jsonb_build_object(
    'now', jsonb_build_object('date', cur.business_date, 'shift', cur.shift) || coalesce((select jsonb_build_object('name', c.name, 'account', c.profile_id is not null,
             'push', exists (select 1 from public.push_subscriptions x where x.user_id = c.profile_id)) from public.store_chief_at() c), '{}'),
    'next', jsonb_build_object('date', nxt.business_date, 'shift', nxt.shift) || coalesce((select jsonb_build_object('name', c.name, 'account', c.profile_id is not null,
             'push', exists (select 1 from public.push_subscriptions x where x.user_id = c.profile_id)) from public.store_chief_at(at) c), '{}'));
end $$;

/** p_to 'lead' (p_date × p_shift = the shift running now or the next one) or 'manager'. */
create function public.send_hq_message(p_to text, p_body text, p_date date default null, p_shift text default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t jsonb := public.hq_message_targets();
  cur record;
  chief record;
  new_id uuid;
  test boolean := public.is_test_account();
begin
  if not public.is_visitor() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_to = 'lead' then
    select * into cur from public.current_slot();
    if cur.business_date = p_date and cur.shift = p_shift then
      select * into chief from public.store_chief_at();
    elsif (t -> 'next' ->> 'date')::date = p_date and t -> 'next' ->> 'shift' = p_shift then
      select * into chief from public.store_chief_at(public.shift_start(p_date, p_shift));
    else
      raise exception 'shift_changed' using errcode = '23514';
    end if;
    if chief.name is null then
      raise exception 'no_lead' using errcode = '23514';
    end if;
    insert into public.hq_reports (to_role, body, created_by, created_name, is_test, slot_date, slot_shift, lead_id, lead_name)
    values ('lead', btrim(p_body), auth.uid(), public.my_shown_name(), test, p_date, p_shift, case when not test then chief.profile_id end, chief.name)
    returning id into new_id;
  elsif p_to = 'manager' then
    insert into public.hq_reports (to_role, body, created_by, created_name, is_test)
    values ('manager', btrim(p_body), auth.uid(), public.my_shown_name(), test) returning id into new_id;
  else
    raise exception 'bad receiver' using errcode = '22023';
  end if;
  perform public.hq_report_push(new_id, 'new', p_body, public.my_shown_name(), 'hq');
  return new_id;
end $$;

revoke execute on function public.hq_message_targets(), public.send_hq_message(text, text, date, text) from public, anon;
grant execute on function public.hq_message_targets(), public.send_hq_message(text, text, date, text) to authenticated;
