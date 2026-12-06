-- 連絡 (2026-12-07, owner): staff write only 1-to-1 (to managers or other staff); groups are read-only for them.
-- Only managers / admins post in 全体 / 店舗 / シフト / 管理者 groups.
create function public.chat_group_post_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null
     and (select t.kind from public.chat_threads t where t.id = new.thread_id) <> 'dm'
     and not public.is_manager() then
    raise exception 'groups_managers_only' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.chat_group_post_guard() from public, anon, authenticated;

create trigger chat_messages_group_guard before insert on public.chat_messages
for each row execute function public.chat_group_post_guard();
