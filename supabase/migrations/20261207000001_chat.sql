-- 連絡 (chat), owner 2026-12-07:
-- * 1-to-1 messages between any two active people (staff ↔ staff, staff ↔ manager). Managers CANNOT read
--   other people's 1-to-1 messages: RLS allows only the two participants.
-- * Groups: 全体 (everyone), each store (home store or shifts there ±31 days, + managers), 管理者 (managers),
--   the shift of the day (date × shift, both stores: people working it + its シフト担当 + managers).
-- * Push for every new message, at any hour (owner: no quiet hours).
-- * The author may edit or recall a message for 1 minute. The previous text goes to chat_revisions, which no
--   app user can read (no policy).
-- * Translations (each reader's language) are written by the Edge Function chat-translate.
-- Test accounts: they read groups but post only in 1-to-1 threads with other test accounts.

alter table public.push_queue drop constraint if exists push_queue_kind_check;
alter table public.push_queue add constraint push_queue_kind_check check (kind in (
  'test', 'recruit', 'named', 'decided', 'assigned', 'upload', 'mgr_change', 'mgr_incident', 'mgr_signup',
  'consent', 'schedule', 'comment', 'shift_request', 'inc_step', 'lost_step', 'chat'));

create table public.chat_threads (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('dm', 'company', 'store', 'shift', 'managers')),
  store_id uuid references public.stores (id),
  business_date date,
  shift text check (shift in ('early', 'middle', 'late')),
  dm_a uuid references public.profiles (id),
  dm_b uuid references public.profiles (id),
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  check ((kind = 'dm') = (dm_a is not null and dm_b is not null)),
  check (kind <> 'dm' or dm_a < dm_b),
  check ((kind = 'store') = (store_id is not null)),
  check ((kind = 'shift') = (business_date is not null and shift is not null))
);
create unique index chat_threads_single on public.chat_threads (kind) where kind in ('company', 'managers');
create unique index chat_threads_store on public.chat_threads (store_id) where kind = 'store';
create unique index chat_threads_shift on public.chat_threads (business_date, shift) where kind = 'shift';
create unique index chat_threads_dm on public.chat_threads (dm_a, dm_b) where kind = 'dm';

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.chat_threads (id),
  author_id uuid not null references public.profiles (id),
  -- empty only after a recall
  body text not null check (char_length(body) <= 2000),
  -- the author's app language when sending (translation source hint)
  lang text not null default 'ja',
  client_id uuid unique,
  translations jsonb not null default '{}',
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  recalled_at timestamptz,
  check (recalled_at is not null or char_length(btrim(body)) > 0)
);
create index chat_messages_thread on public.chat_messages (thread_id, created_at desc);

-- earlier text of edited / recalled messages: kept (data is never deleted) but readable by nobody in the app
create table public.chat_revisions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.chat_messages (id),
  body text not null,
  action text not null check (action in ('edit', 'recall')),
  at timestamptz not null default now()
);

create table public.chat_reads (
  thread_id uuid not null references public.chat_threads (id),
  user_id uuid not null references public.profiles (id),
  read_at timestamptz not null default now(),
  primary key (thread_id, user_id)
);

-- the 連絡 notice (who reads what) accepted once per person
create table public.chat_notice (
  user_id uuid primary key references public.profiles (id),
  accepted_at timestamptz not null default now()
);

alter table public.chat_threads enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_revisions enable row level security;
alter table public.chat_reads enable row level security;
alter table public.chat_notice enable row level security;
revoke all on public.chat_threads, public.chat_messages, public.chat_revisions, public.chat_reads, public.chat_notice from anon;
revoke all on public.chat_revisions from authenticated;

-- ---------------------------------------------------------------------------
-- membership
-- ---------------------------------------------------------------------------
create function public.chat_is_member(p_thread uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  with t as (select * from public.chat_threads where id = p_thread),
  u as (select * from public.profiles where id = p_user and status = 'active'),
  mgr as (select exists (select 1 from u where role in ('manager', 'admin')) as yes)
  select exists (select 1 from u) and coalesce((
    select case t.kind
      when 'dm' then p_user in (t.dm_a, t.dm_b)
      when 'company' then true
      when 'managers' then (select yes from mgr)
      when 'store' then (select yes from mgr)
        or exists (select 1 from u where u.home_store_id = t.store_id)
        or exists (select 1 from public.shift_assignments a, u
                    where a.roster_name = u.roster_name and a.store_id = t.store_id
                      and a.business_date between (now() at time zone 'Asia/Tokyo')::date - 31 and (now() at time zone 'Asia/Tokyo')::date + 31)
      when 'shift' then (select yes from mgr)
        or exists (select 1 from public.shift_assignments a, u
                    where a.roster_name = u.roster_name and a.business_date = t.business_date and a.shift = t.shift)
        or exists (select 1 from public.shift_leads l, u
                    where l.roster_name = u.roster_name and l.business_date = t.business_date and l.shift = t.shift)
    end
    from t), false)
$$;
revoke execute on function public.chat_is_member(uuid, uuid) from public, anon, authenticated;

create function public.chat_can_read(p_thread uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select public.chat_is_member(p_thread, auth.uid()) $$;
revoke execute on function public.chat_can_read(uuid) from public, anon;
grant execute on function public.chat_can_read(uuid) to authenticated;

-- 1-to-1: only the two people (managers included only when they are one of them)
create policy chat_threads_select on public.chat_threads for select to authenticated using (public.chat_can_read(id));
create policy chat_messages_select on public.chat_messages for select to authenticated using (public.chat_can_read(thread_id));
create policy chat_reads_select on public.chat_reads for select to authenticated using (user_id = auth.uid());
create policy chat_notice_select on public.chat_notice for select to authenticated using (user_id = auth.uid());

-- members of a thread (push recipients, 既読 counts)
create function public.chat_member_ids(p_thread uuid) returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select p.id from public.profiles p
   where p.status = 'active' and public.chat_is_member(p_thread, p.id)
$$;
revoke execute on function public.chat_member_ids(uuid) from public, anon, authenticated;

-- group label for push texts (Japanese names of stores / shifts)
create function public.chat_label(p_thread uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select case t.kind
    when 'company' then '全体'
    when 'managers' then '管理者'
    when 'store' then (select s.name_ja from public.stores s where s.id = t.store_id)
    when 'shift' then to_char(t.business_date, 'FMMM/FMDD') || ' '
                      || case t.shift when 'early' then '早番' when 'middle' then '中番' else '遅番' end
    else null end
  from public.chat_threads t where t.id = p_thread
$$;
revoke execute on function public.chat_label(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------
create function public.chat_accept_notice() returns void
language sql security definer set search_path = ''
as $$
  insert into public.chat_notice (user_id) select auth.uid() where public.is_active()
  on conflict (user_id) do update set accepted_at = now()
$$;
revoke execute on function public.chat_accept_notice() from public, anon;
grant execute on function public.chat_accept_notice() to authenticated;

-- the 1-to-1 thread with p_other (created on first use)
create function public.chat_open_dm(p_other uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  a uuid := least(auth.uid(), p_other);
  b uuid := greatest(auth.uid(), p_other);
  tid uuid;
begin
  if not public.is_active() then
    raise exception 'not active' using errcode = '42501';
  end if;
  if p_other is null or p_other = auth.uid()
     or not exists (select 1 from public.profiles where id = p_other and status = 'active') then
    raise exception 'bad_person' using errcode = '22023';
  end if;
  -- test accounts and real people never meet
  if public.is_test_account() is distinct from public.is_test_profile(p_other) then
    raise exception 'bad_person' using errcode = '22023';
  end if;
  insert into public.chat_threads (kind, dm_a, dm_b) values ('dm', a, b)
  on conflict (dm_a, dm_b) where kind = 'dm' do nothing;
  select id into tid from public.chat_threads where kind = 'dm' and dm_a = a and dm_b = b;
  return tid;
end $$;
revoke execute on function public.chat_open_dm(uuid) from public, anon;
grant execute on function public.chat_open_dm(uuid) to authenticated;

-- group threads are created when someone first sees them
create function public.chat_group_thread(p_kind text, p_store uuid default null, p_date date default null, p_shift text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  tid uuid;
begin
  if p_kind in ('company', 'managers') then
    insert into public.chat_threads (kind) values (p_kind) on conflict (kind) where kind in ('company', 'managers') do nothing;
    select id into tid from public.chat_threads where kind = p_kind;
  elsif p_kind = 'store' then
    insert into public.chat_threads (kind, store_id) values ('store', p_store) on conflict (store_id) where kind = 'store' do nothing;
    select id into tid from public.chat_threads where kind = 'store' and store_id = p_store;
  elsif p_kind = 'shift' then
    insert into public.chat_threads (kind, business_date, shift) values ('shift', p_date, p_shift)
    on conflict (business_date, shift) where kind = 'shift' do nothing;
    select id into tid from public.chat_threads where kind = 'shift' and business_date = p_date and shift = p_shift;
  end if;
  return tid;
end $$;
revoke execute on function public.chat_group_thread(text, uuid, date, text) from public, anon, authenticated;

-- 連絡 list: my groups (created on demand) and my 1-to-1 threads, with the last message and unread counts.
-- Shift groups: yesterday → tomorrow where I work or lead; managers see the shift now and the next one,
-- plus any shift group of those days that has messages.
create function public.chat_inbox()
returns table (id uuid, kind text, store_id uuid, business_date date, shift text, other_id uuid, other_name text,
               other_active boolean, last_message_at timestamptz, last_body text, last_author text, last_recalled boolean,
               unread int)
language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles;
  today date := (now() at time zone 'Asia/Tokyo')::date;
  cur record;
  s record;
begin
  select * into me from public.profiles p where p.id = auth.uid() and p.status = 'active';
  if me.id is null then
    raise exception 'not active' using errcode = '42501';
  end if;
  perform public.chat_group_thread('company');
  if me.role in ('manager', 'admin') then
    perform public.chat_group_thread('managers');
  end if;
  for s in select st.id from public.stores st where st.active loop
    perform public.chat_group_thread('store', s.id);
  end loop;
  select * into cur from public.current_slot();
  if me.role in ('manager', 'admin') then
    perform public.chat_group_thread('shift', null, cur.business_date, cur.shift);
    if cur.shift = 'late' then
      perform public.chat_group_thread('shift', null, cur.business_date + 1, 'early');
    else
      perform public.chat_group_thread('shift', null, cur.business_date, case cur.shift when 'early' then 'middle' else 'late' end);
    end if;
  elsif me.roster_name is not null then
    for s in
      select distinct a.business_date, a.shift from public.shift_assignments a
       where a.roster_name = me.roster_name and a.business_date between today - 1 and today + 1
      union
      select l.business_date, l.shift from public.shift_leads l
       where l.roster_name = me.roster_name and l.business_date between today - 1 and today + 1
    loop
      perform public.chat_group_thread('shift', null, s.business_date, s.shift);
    end loop;
  end if;

  return query
  select t.id, t.kind, t.store_id, t.business_date, t.shift,
         o.id, coalesce(nullif(o.display_name, ''), o.full_name), o.status = 'active',
         t.last_message_at, lm.body, lm.author, lm.recalled_at is not null,
         (select count(*)::int from public.chat_messages m
           where m.thread_id = t.id and m.author_id <> me.id and m.recalled_at is null
             and m.created_at > coalesce((select r.read_at from public.chat_reads r where r.thread_id = t.id and r.user_id = me.id), '-infinity'))
    from public.chat_threads t
    left join public.profiles o on t.kind = 'dm' and o.id = case when t.dm_a = me.id then t.dm_b else t.dm_a end
    left join lateral (
      select m.body, m.recalled_at, coalesce(nullif(p.display_name, ''), p.full_name) as author
        from public.chat_messages m join public.profiles p on p.id = m.author_id
       where m.thread_id = t.id order by m.created_at desc limit 1
    ) lm on true
   where public.chat_is_member(t.id, me.id)
     and (t.kind <> 'dm' or t.last_message_at is not null or me.id in (t.dm_a, t.dm_b))
     and (t.kind <> 'shift' or (t.business_date between today - 1 and today + 1
          and (me.role not in ('manager', 'admin') or t.last_message_at is not null
               or (t.business_date, t.shift) = (cur.business_date, cur.shift)
               or (t.business_date, t.shift) = (case when cur.shift = 'late' then cur.business_date + 1 else cur.business_date end,
                                                case cur.shift when 'early' then 'middle' when 'middle' then 'late' else 'early' end))))
     and (t.kind <> 'dm' or (o.id is not null and (public.is_test_account() or not o.is_test_account)))
   order by case t.kind when 'dm' then 1 else 0 end, t.last_message_at desc nulls last;
end $$;
revoke execute on function public.chat_inbox() from public, anon;
grant execute on function public.chat_inbox() to authenticated;

-- messages of one thread, newest first (p_before = page older), with 既読 counts for my own messages
create function public.chat_thread_messages(p_thread uuid, p_before timestamptz default null, p_limit int default 60)
returns table (id uuid, author_id uuid, author_name text, body text, lang text, translation text,
               created_at timestamptz, edited_at timestamptz, recalled_at timestamptz, read_count int)
language sql stable security definer set search_path = ''
as $$
  select m.id, m.author_id, coalesce(nullif(p.display_name, ''), p.full_name),
         case when m.recalled_at is null then m.body else '' end, m.lang,
         case when m.recalled_at is null then m.translations ->> (select locale from public.profiles where id = auth.uid()) end,
         m.created_at, m.edited_at, m.recalled_at,
         case when m.author_id = auth.uid() then
           (select count(*)::int from public.chat_reads r where r.thread_id = m.thread_id and r.user_id <> m.author_id and r.read_at >= m.created_at)
         end
    from public.chat_messages m join public.profiles p on p.id = m.author_id
   where public.chat_can_read(p_thread) and m.thread_id = p_thread
     and (p_before is null or m.created_at < p_before)
   order by m.created_at desc
   limit least(greatest(p_limit, 1), 200)
$$;
revoke execute on function public.chat_thread_messages(uuid, timestamptz, int) from public, anon;
grant execute on function public.chat_thread_messages(uuid, timestamptz, int) to authenticated;

create function public.chat_mark_read(p_thread uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.chat_can_read(p_thread) then
    raise exception 'not a member' using errcode = '42501';
  end if;
  insert into public.chat_reads (thread_id, user_id) values (p_thread, auth.uid())
  on conflict (thread_id, user_id) do update set read_at = now();
end $$;
revoke execute on function public.chat_mark_read(uuid) from public, anon;
grant execute on function public.chat_mark_read(uuid) to authenticated;

create function public.chat_send(p_thread uuid, p_body text, p_client uuid default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t public.chat_threads;
  me public.profiles;
  v_body text := btrim(coalesce(p_body, ''));
  mid uuid;
  member uuid;
  label text;
begin
  select * into me from public.profiles p where p.id = auth.uid() and p.status = 'active';
  select * into t from public.chat_threads ct where ct.id = p_thread;
  if me.id is null or t.id is null or not public.chat_is_member(t.id, me.id) then
    raise exception 'not a member' using errcode = '42501';
  end if;
  if char_length(v_body) = 0 or char_length(v_body) > 2000 then
    raise exception 'bad body' using errcode = '22023';
  end if;
  if me.is_test_account and t.kind <> 'dm' then
    raise exception 'test account: read only (chat)' using errcode = '42501';
  end if;
  if t.kind = 'dm' and not exists (
       select 1 from public.profiles o where o.id = case when t.dm_a = me.id then t.dm_b else t.dm_a end and o.status = 'active') then
    raise exception 'person not active' using errcode = '22023';
  end if;
  if p_client is not null then
    select m.id into mid from public.chat_messages m where m.client_id = p_client and m.author_id = me.id;
    if mid is not null then
      return mid; -- a retry of a message already saved
    end if;
  end if;
  insert into public.chat_messages (thread_id, author_id, body, lang, client_id)
  values (t.id, me.id, v_body, me.locale, p_client) returning id into mid;
  update public.chat_threads set last_message_at = now() where id = t.id;
  insert into public.chat_reads (thread_id, user_id) values (t.id, me.id)
  on conflict (thread_id, user_id) do update set read_at = now();
  label := public.chat_label(t.id);
  for member in select public.chat_member_ids(t.id) loop
    if member <> me.id then
      perform public.queue_push(member, 'chat',
        jsonb_build_object('author', coalesce(nullif(me.display_name, ''), me.full_name), 'body', left(v_body, 100), 'group', label),
        '/chat/' || t.id, false, 'chat:' || mid || ':' || member);
    end if;
  end loop;
  return mid;
end $$;
revoke execute on function public.chat_send(uuid, text, uuid) from public, anon;
grant execute on function public.chat_send(uuid, text, uuid) to authenticated;

-- edit (p_body) or recall (p_body null) my own message within 1 minute
create function public.chat_change(p_message uuid, p_body text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m public.chat_messages;
  v_body text := btrim(coalesce(p_body, ''));
begin
  select * into m from public.chat_messages cm where cm.id = p_message for update;
  if m.id is null or m.author_id <> auth.uid() or not public.is_active() then
    raise exception 'not your message' using errcode = '42501';
  end if;
  if m.recalled_at is not null then
    raise exception 'recalled' using errcode = '22023';
  end if;
  if now() - m.created_at > interval '1 minute' then
    raise exception 'too_late' using errcode = '22023';
  end if;
  if p_body is not null and (char_length(v_body) = 0 or char_length(v_body) > 2000) then
    raise exception 'bad body' using errcode = '22023';
  end if;
  insert into public.chat_revisions (message_id, body, action) values (m.id, m.body, case when p_body is null then 'recall' else 'edit' end);
  if p_body is null then
    update public.chat_messages set body = '', translations = '{}', recalled_at = now() where id = m.id;
  else
    update public.chat_messages set body = v_body, translations = '{}', edited_at = now() where id = m.id;
  end if;
end $$;
revoke execute on function public.chat_change(uuid, text) from public, anon;
grant execute on function public.chat_change(uuid, text) to authenticated;

-- Edge Function chat-translate (service role) saves a translation only if the text did not change meanwhile
create function public.chat_save_translation(p_message uuid, p_locale text, p_source text, p_text text) returns void
language sql security definer set search_path = ''
as $$
  update public.chat_messages
     set translations = translations || jsonb_build_object(p_locale, p_text)
   where id = p_message and body = p_source and recalled_at is null
$$;
revoke execute on function public.chat_save_translation(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.chat_save_translation(uuid, text, text, text) to service_role;

-- live updates in the app (Realtime respects the RLS above)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;
