-- 本部への連絡, phase 2 of 本部の連絡先 (owner, 2026-12-28): send a problem to 金龍本部 in the app.
--
--   責任者 / サブ責任者 on duty (or a 管理者) sends → 金龍本部 gets a notification → 「確認しました」 → both sides write → 完了.
--   * hq_reports is apart from incidents: 金龍本部 sees only what was sent here, never the クレーム・事故 record, its
--     customer data or the staff messages. incident_id only links our side back to the record.
--   * hq_report_messages = replies and steps (event), append-only.
--   * Switch app_kv hq_reports_open: until it is on, only 管理者 can send (trial with a test 金龍本部 account).
--   * is_test = sent as a test by a 管理者; only those can be deleted.
--   * Not confirmed after 10 min (urgent) / 30 min → the sender is told once to call.
--   * 金龍本部 accounts may now turn notifications on (save_push_subscription, send_test_push).

create table public.hq_reports (
  id uuid primary key default gen_random_uuid(),
  report_no int generated always as identity,
  store_id uuid not null references public.stores (id),
  kind text not null check (kind in ('equipment', 'complaint', 'injury', 'foreign_object', 'food_poisoning', 'payment', 'other')),
  urgent boolean not null default false,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  original_text text,
  source_lang text,
  incident_id uuid references public.incidents (id) on delete set null,
  created_by uuid references public.profiles (id) on delete set null,
  created_name text not null,
  status text not null default 'open' check (status in ('open', 'confirmed', 'closed')),
  confirmed_name text,
  confirmed_at timestamptz,
  closed_at timestamptz,
  reminded_at timestamptz,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index hq_reports_created on public.hq_reports (created_at desc);
create index hq_reports_incident on public.hq_reports (incident_id) where incident_id is not null;
create trigger hq_reports_updated before update on public.hq_reports for each row execute function public.set_updated_at();

create table public.hq_report_messages (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.hq_reports (id) on delete cascade,
  author_id uuid references public.profiles (id) on delete set null,
  author_name text not null,
  side text not null check (side in ('hq', 'store')),
  event text check (event in ('confirmed', 'closed', 'reopened')),
  body text check (char_length(btrim(body)) between 1 and 1000),
  original_text text,
  created_at timestamptz not null default now(),
  check ((event is null) <> (body is null))
);
create index hq_report_messages_report on public.hq_report_messages (report_id, id);

-- true only for the signed-in person themself; used by the policies below
grant execute on function public.is_store_lead_at(timestamptz) to authenticated;

/** 'hq' = 金龍本部, 'store' = our side (管理者, the sender, the 責任者 / サブ責任者 on duty: open or last 7 days), null = no access */
create function public.hq_report_side(p_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when public.is_visitor() then 'hq'
    when public.is_manager() then 'store'
    when public.is_active() and r.created_by = auth.uid() then 'store'
    when (r.status <> 'closed' or r.created_at > now() - interval '7 days') and public.is_store_lead_at() then 'store'
  end from public.hq_reports r where r.id = p_id
$$;
revoke execute on function public.hq_report_side(uuid) from public, anon;
grant execute on function public.hq_report_side(uuid) to authenticated;

alter table public.hq_reports enable row level security;
alter table public.hq_report_messages enable row level security;
revoke all on public.hq_reports, public.hq_report_messages from anon, authenticated;
grant select on public.hq_reports, public.hq_report_messages to authenticated;
create policy hq_reports_select on public.hq_reports for select to authenticated
  using ((select public.hq_can_edit()) or ((select public.is_active()) and created_by = auth.uid())
         or ((status <> 'closed' or created_at > now() - interval '7 days') and (select public.is_store_lead_at())));
create policy hq_report_messages_select on public.hq_report_messages for select to authenticated
  using (public.hq_report_side(report_id) is not null);

-- ---------------------------------------------------------------------------
-- notifications
-- ---------------------------------------------------------------------------
alter table public.push_queue drop constraint if exists push_queue_kind_check;
alter table public.push_queue add constraint push_queue_kind_check check (kind in (
  'test', 'recruit', 'named', 'decided', 'assigned', 'upload', 'mgr_change', 'mgr_incident', 'mgr_signup',
  'consent', 'schedule', 'comment', 'shift_request', 'inc_step', 'lost_step', 'chat',
  'open_shift', 'open_decided', 'mgr_open', 'hq_report'));

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not (public.is_active() or public.is_visitor()) then
    raise exception 'not active' using errcode = '42501';
  end if;
  if coalesce(p_endpoint, '') !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'bad subscription' using errcode = '22023';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent;
end $$;

create or replace function public.send_test_push()
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not (public.is_active() or public.is_visitor()) then
    raise exception 'not active' using errcode = '42501';
  end if;
  if not exists (select 1 from public.push_subscriptions s where s.user_id = auth.uid()) then
    raise exception 'no subscription' using errcode = '22023';
  end if;
  perform public.queue_push(auth.uid(), 'test', '{}', '/profile', true);
end $$;

/** Tell the other side (never the person who did it). p_event: new | reply | confirmed | closed | reopened | remind */
create function public.hq_report_push(p_id uuid, p_event text, p_body text, p_actor text, p_from text) returns void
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
         when p_event = 'remind' then p.id = r.created_by and p.status = 'active'
         when p_from = 'store' then p.status = 'visitor' or (p_event = 'new' and p.status = 'active' and p.role in ('manager', 'admin') and not r.is_test)
         else p.status = 'active' and (p.id = r.created_by
                or exists (select 1 from public.hq_report_messages m where m.report_id = r.id and m.side = 'store' and m.author_id = p.id))
       end
  loop
    perform public.queue_push(u, 'hq_report', d, '/hq-reports?open=' || r.id, r.urgent or p_event = 'remind');
  end loop;
end $$;
revoke execute on function public.hq_report_push(uuid, text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- actions
-- ---------------------------------------------------------------------------
create function public.my_shown_name() returns text
language sql stable security definer set search_path = ''
as $$ select coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.full_name), ''), '—') from public.profiles p where p.id = auth.uid() $$;
revoke execute on function public.my_shown_name() from public, anon, authenticated;

create function public.hq_reports_open() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select k.value = 'true' from public.app_kv k where k.key = 'hq_reports_open'), false) $$;
revoke execute on function public.hq_reports_open() from public, anon, authenticated;

create function public.hq_can_send() returns boolean
language sql stable security definer set search_path = ''
as $$ select not public.is_test_account() and (public.is_manager() or (public.hq_reports_open() and public.is_store_lead_at())) $$;
revoke execute on function public.hq_can_send() from public, anon, authenticated;

/** can_send, open (switch), receivers = 金龍本部 accounts with notifications on, accounts = all 金龍本部 accounts */
create function public.hq_report_access() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'can_send', public.hq_can_send(), 'open', public.hq_reports_open(),
    'accounts', (select count(*) from public.profiles p where p.status = 'visitor'),
    'receivers', (select count(*) from public.profiles p where p.status = 'visitor' and not p.is_test_account
                    and exists (select 1 from public.push_subscriptions s where s.user_id = p.id)))
   where public.is_active() or public.is_visitor()
$$;

create function public.set_hq_reports_open(p_open boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_manager() or public.is_test_account() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  insert into public.app_kv (key, value) values ('hq_reports_open', case when p_open then 'true' else 'false' end)
  on conflict (key) do update set value = excluded.value;
end $$;

create function public.send_hq_report(p_store uuid, p_kind text, p_urgent boolean, p_body text, p_original text default null,
                                      p_lang text default null, p_incident uuid default null, p_test boolean default false)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  new_id uuid;
begin
  if not public.hq_can_send() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_test and not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  insert into public.hq_reports (store_id, kind, urgent, body, original_text, source_lang, incident_id, created_by, created_name, is_test)
  values (p_store, p_kind, coalesce(p_urgent, false), btrim(p_body), p_original, p_lang, p_incident, auth.uid(), public.my_shown_name(), coalesce(p_test, false))
  returning id into new_id;
  perform public.hq_report_push(new_id, 'new', p_body, public.my_shown_name(), 'store');
  return new_id;
end $$;

/** Row lock + rights for one report. */
create function public.hq_report_lock(p_id uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  side text := public.hq_report_side(p_id);
begin
  if side is null or public.is_test_account() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform 1 from public.hq_reports where id = p_id for update;
  return side;
end $$;
revoke execute on function public.hq_report_lock(uuid) from public, anon, authenticated;

/** 確認しました (金龍本部 only) / 完了 / もう一度開く. Doing the same thing twice changes nothing. */
create function public.act_hq_report(p_id uuid, p_action text) returns void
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
  if p_action = 'confirmed' and side <> 'hq' then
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

/** A reply. The first one of 金龍本部 also confirms the report. */
create function public.reply_hq_report(p_id uuid, p_body text, p_original text default null) returns void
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
  if side = 'hq' and st = 'open' then
    update public.hq_reports set status = 'confirmed', confirmed_at = now(), confirmed_name = me where id = p_id;
    insert into public.hq_report_messages (report_id, author_id, author_name, side, event) values (p_id, auth.uid(), me, side, 'confirmed');
  end if;
  insert into public.hq_report_messages (report_id, author_id, author_name, side, body, original_text) values (p_id, auth.uid(), me, side, btrim(p_body), p_original);
  perform public.hq_report_push(p_id, 'reply', p_body, me, side);
end $$;

create function public.delete_hq_test_report(p_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_manager() or public.is_test_account() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  delete from public.hq_reports where id = p_id and is_test;
  if not found then
    raise exception 'not a test report' using errcode = 'P0002';
  end if;
end $$;

/** Nobody at 金龍本部 confirmed in time → tell the sender once (cron, every 5 minutes). */
create function public.remind_hq_reports() returns int
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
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
  return n;
end $$;
revoke execute on function public.remind_hq_reports() from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'hq_report_access()', 'set_hq_reports_open(boolean)', 'send_hq_report(uuid, text, boolean, text, text, text, uuid, boolean)',
    'act_hq_report(uuid, text)', 'reply_hq_report(uuid, text, text)', 'delete_hq_test_report(uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('hq-report-reminders', '*/5 * * * *', 'select public.remind_hq_reports()');
  end if;
end $$;
