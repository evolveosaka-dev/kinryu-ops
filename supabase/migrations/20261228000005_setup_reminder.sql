-- 「ホーム画面に追加・通知をオン」 reminder mails (owner, 2026-12-28). Only people without notifications on any phone,
-- at most 2 mails each (the 2nd 3 days later), only accounts made before the start. Nothing is sent until
-- app_kv setup_reminder_start holds a time; deleting that row stops it. Sent by send-notifications action "setup".

create table public.setup_reminders (
  user_id uuid not null references public.profiles (id) on delete cascade,
  round smallint not null check (round in (1, 2)),
  sent_at timestamptz not null default now(),
  primary key (user_id, round)
);
alter table public.setup_reminders enable row level security;
revoke all on public.setup_reminders from anon, authenticated;

create function public.setup_reminders_due() returns table (user_id uuid, email text, name text, locale text, round smallint)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.email, coalesce(nullif(btrim(p.display_name), ''), p.full_name, ''), p.locale, (case when r.n = 0 then 1 else 2 end)::smallint
    from public.profiles p
    cross join lateral (select count(*) as n, max(x.sent_at) as last from public.setup_reminders x where x.user_id = p.id) r
   where p.status = 'active' and not p.is_test_account and p.email like '%@%' and p.email not like '%@example.com'
     and p.created_at < (select k.value::timestamptz from public.app_kv k where k.key = 'setup_reminder_start')
     and not exists (select 1 from public.push_subscriptions s where s.user_id = p.id)
     and (r.n = 0 or (r.n = 1 and public.tokyo_today() - (r.last at time zone 'Asia/Tokyo')::date >= 3))
$$;
revoke execute on function public.setup_reminders_due() from public, anon, authenticated;

/** Marks them as sent and returns them, so that two runs can never mail the same person twice. */
create function public.claim_setup_reminders() returns table (user_id uuid, email text, name text, locale text, round smallint)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
    with due as materialized (select * from public.setup_reminders_due()),
         ins as (insert into public.setup_reminders (user_id, round) select d.user_id, d.round from due d on conflict do nothing returning user_id, round)
    select d.* from due d join ins i on i.user_id = d.user_id and i.round = d.round;
end $$;
revoke execute on function public.claim_setup_reminders() from public, anon, authenticated;
grant execute on function public.claim_setup_reminders() to service_role;
grant select, delete on public.setup_reminders to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    -- 10:00 JST
    perform cron.schedule('setup-reminder', '0 1 * * *', $job$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'notify_url'),
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'notify_secret')),
        body := '{"action":"setup"}'::jsonb,
        timeout_milliseconds := 60000)
      where exists (select 1 from public.setup_reminders_due())
    $job$);
  end if;
end $$;
