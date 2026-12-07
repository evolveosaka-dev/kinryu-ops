-- 連絡 photos (2026-12-07, owner): only managers attach photos, and only to group notices (全体 / 店舗 / シフト / 管理者).
-- No photos in 1-to-1 messages (for anyone). Files: private Storage bucket "chat", path <thread id>/<uuid>.jpg,
-- readable by the people who can read that thread (signed URLs). Max 4 photos per message; text optional with photos.

alter table public.chat_messages add column images text[] not null default '{}'
  check (cardinality(images) <= 4);

do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.chat_messages'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) like '%btrim(body)%' loop
    execute format('alter table public.chat_messages drop constraint %I', c);
  end loop;
end $$;
alter table public.chat_messages add constraint chat_messages_has_content
  check (recalled_at is not null or char_length(btrim(body)) > 0 or cardinality(images) > 0);

drop function public.chat_send(uuid, text, uuid);
create function public.chat_send(p_thread uuid, p_body text, p_client uuid default null, p_images text[] default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t public.chat_threads;
  me public.profiles;
  v_body text := btrim(coalesce(p_body, ''));
  v_images text[] := coalesce(p_images, '{}');
  img text;
  mid uuid;
  member uuid;
  label text;
begin
  select * into me from public.profiles p where p.id = auth.uid() and p.status = 'active';
  select * into t from public.chat_threads ct where ct.id = p_thread;
  if me.id is null or t.id is null or not public.chat_is_member(t.id, me.id) then
    raise exception 'not a member' using errcode = '42501';
  end if;
  if char_length(v_body) > 2000 or (char_length(v_body) = 0 and cardinality(v_images) = 0) then
    raise exception 'bad body' using errcode = '22023';
  end if;
  if cardinality(v_images) > 0 then
    if t.kind = 'dm' or not public.is_manager() then
      raise exception 'images_managers_only' using errcode = '42501';
    end if;
    if cardinality(v_images) > 4 then
      raise exception 'too many images' using errcode = '22023';
    end if;
    foreach img in array v_images loop
      if img !~ ('^' || t.id::text || '/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$') then
        raise exception 'bad image path' using errcode = '22023';
      end if;
    end loop;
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
  insert into public.chat_messages (thread_id, author_id, body, lang, client_id, images)
  values (t.id, me.id, v_body, me.locale, p_client, v_images) returning id into mid;
  update public.chat_threads set last_message_at = now() where id = t.id;
  insert into public.chat_reads (thread_id, user_id) values (t.id, me.id)
  on conflict (thread_id, user_id) do update set read_at = now();
  label := public.chat_label(t.id);
  for member in select public.chat_member_ids(t.id) loop
    if member <> me.id then
      perform public.queue_push(member, 'chat',
        jsonb_build_object('author', coalesce(nullif(me.display_name, ''), me.full_name),
                           'body', coalesce(nullif(left(v_body, 100), ''), '📷'), 'group', label),
        '/chat/' || t.id, false, 'chat:' || mid || ':' || member);
    end if;
  end loop;
  return mid;
end $$;
revoke execute on function public.chat_send(uuid, text, uuid, text[]) from public, anon;
grant execute on function public.chat_send(uuid, text, uuid, text[]) to authenticated;

drop function public.chat_thread_messages(uuid, timestamptz, int);
create function public.chat_thread_messages(p_thread uuid, p_before timestamptz default null, p_limit int default 60)
returns table (id uuid, author_id uuid, author_name text, body text, lang text, translation text,
               created_at timestamptz, edited_at timestamptz, recalled_at timestamptz, read_count int, images text[])
language sql stable security definer set search_path = ''
as $$
  select m.id, m.author_id, coalesce(nullif(p.display_name, ''), p.full_name),
         case when m.recalled_at is null then m.body else '' end, m.lang,
         case when m.recalled_at is null then m.translations ->> (select locale from public.profiles where id = auth.uid()) end,
         m.created_at, m.edited_at, m.recalled_at,
         case when m.author_id = auth.uid() then
           (select count(*)::int from public.chat_reads r where r.thread_id = m.thread_id and r.user_id <> m.author_id and r.read_at >= m.created_at)
         end,
         case when m.recalled_at is null then m.images else '{}'::text[] end
    from public.chat_messages m join public.profiles p on p.id = m.author_id
   where public.chat_can_read(p_thread) and m.thread_id = p_thread
     and (p_before is null or m.created_at < p_before)
   order by m.created_at desc
   limit least(greatest(p_limit, 1), 200)
$$;
revoke execute on function public.chat_thread_messages(uuid, timestamptz, int) from public, anon;
grant execute on function public.chat_thread_messages(uuid, timestamptz, int) to authenticated;

-- thread id of a Storage path "<thread id>/<file>" (null when it is not one)
create function public.chat_path_thread(p_name text) returns uuid
language sql immutable set search_path = ''
as $$
  select case when p_name ~ '^[0-9a-f-]{36}/' then split_part(p_name, '/', 1)::uuid end
$$;

do $$
begin
  if to_regclass('storage.objects') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('chat', 'chat', false, 5 * 1024 * 1024, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do nothing;
    create policy chat_photo_read on storage.objects for select to authenticated
      using (bucket_id = 'chat' and public.chat_can_read(public.chat_path_thread(name)));
    create policy chat_photo_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'chat' and public.is_manager() and not public.is_test_account()
                  and exists (select 1 from public.chat_threads t
                               where t.id = public.chat_path_thread(name) and t.kind <> 'dm'));
  end if;
end $$;
