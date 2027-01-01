-- A 管理者 moves an account to a new login e-mail (the person lost the old mail / Google account).
-- The Edge Function login-email changes auth.users with the Admin API; these two functions hold the rules
-- and the clean-up. Both are for the service role only.

/** null = allowed, otherwise a short code the app translates. */
create function public.login_email_change_error(p_actor uuid, p_user uuid, p_email text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  actor public.profiles;
  target public.profiles;
  mail text := lower(btrim(coalesce(p_email, '')));
begin
  select * into actor from public.profiles where id = p_actor;
  if not found or actor.status <> 'active' or actor.role not in ('manager', 'admin') or actor.is_test_account then
    return 'forbidden';
  end if;
  select * into target from public.profiles where id = p_user;
  if not found then return 'not_found'; end if;
  if target.id = actor.id or target.is_test_account or target.status in ('inactive', 'rejected') then
    return 'forbidden';
  end if;
  -- whoever owns the mailbox owns the account: manager accounts only through a system admin
  if target.role in ('manager', 'admin') and actor.role <> 'admin' then return 'admin_only'; end if;
  if mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or mail like '%@example.com' then return 'bad_email'; end if;
  if mail = lower(coalesce(target.email, '')) then return 'same_email'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = mail and u.id <> p_user)
     or exists (select 1 from public.profiles p where lower(p.email) = mail and p.id <> p_user) then
    return 'email_taken';
  end if;
  return null;
end $$;

/** After auth.users has the new address: unlink Google, sign out everywhere, update the profile, keep the history. */
create function public.finish_login_email_change(p_actor uuid, p_user uuid, p_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  mail text := lower(btrim(p_email));
  err text := public.login_email_change_error(p_actor, p_user, p_email);
  old_mail text;
begin
  if err is not null then raise exception '%', err using errcode = '42501'; end if;
  select lower(email) into old_mail from public.profiles where id = p_user for update;

  delete from auth.identities where user_id = p_user and provider <> 'email';
  delete from auth.sessions where user_id = p_user;
  delete from public.push_subscriptions where user_id = p_user;
  update public.profiles set email = mail where id = p_user;
  update public.notify_recipients r set email = mail
   where r.email = old_mail and not exists (select 1 from public.notify_recipients x where x.email = mail);

  insert into public.audit_log (actor_id, table_name, row_id, action, diff)
  values (p_actor, 'profiles', p_user, 'login_email', jsonb_build_object('email', jsonb_build_array(old_mail, mail)));
end $$;

revoke execute on function public.login_email_change_error(uuid, uuid, text), public.finish_login_email_change(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.login_email_change_error(uuid, uuid, text), public.finish_login_email_change(uuid, uuid, text)
  to service_role;
