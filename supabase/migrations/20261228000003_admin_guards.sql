-- Two gaps found in the permission review (owner, 2026-12-28):
--   A1. bootstrap_accounts gives a role to a new sign-up, also 'admin' (payroll). Managers could write it → system admins only.
--   A2. a manager could lock a system admin (profiles.status) → system admins only.

drop policy if exists bootstrap_manage on public.bootstrap_accounts;
drop policy if exists bootstrap_admin on public.bootstrap_accounts;
create policy bootstrap_admin on public.bootstrap_accounts for all to authenticated
  using (public.is_admin() and not public.is_test_account()) with check (public.is_admin() and not public.is_test_account());

CREATE OR REPLACE FUNCTION public.guard_profile_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.full_name is not null then
    new.full_name := regexp_replace(btrim(new.full_name), '\s+', ' ', 'g');
  end if;
  if new.lead_phone is not null then
    -- full-width digits / dashes, spaces and brackets → 090-1234-5678
    new.lead_phone := translate(new.lead_phone, '０１２３４５６７８９＋－ー‐', '0123456789+---');
    new.lead_phone := regexp_replace(new.lead_phone, '[\s()（）]+', '-', 'g');
    new.lead_phone := regexp_replace(new.lead_phone, '-{2,}', '-', 'g');
    new.lead_phone := nullif(btrim(new.lead_phone, '-'), '');
  end if;
  -- 金龍社 accounts: status 'visitor' instead of 'active'; no staff rights or shift-table name
  if new.role = 'visitor' then
    if new.status = 'active' then
      new.status := 'visitor';
    end if;
    new.roster_name := null;
    new.can_patrol := false;
    new.can_lead_shift := false;
    new.lead_phone := null;
  elsif new.status = 'visitor' then
    new.status := 'active';
  end if;
  if auth.uid() is null then
    return new;
  end if;
  -- テスト管理者 / システム管理者: only admins give or take these
  if (new.is_test_account is distinct from old.is_test_account
      or new.keep_test_data is distinct from old.keep_test_data
      or (new.role is distinct from old.role and 'admin' in (new.role, old.role)))
     and not public.is_admin() then
    raise exception 'only a system admin can change test managers or admins' using errcode = '42501';
  end if;
  -- a system admin's account: only that person or another system admin may lock it or change its e-mail
  if old.role = 'admin' and (new.status is distinct from old.status or new.email is distinct from old.email) and not public.is_admin() then
    raise exception 'only a system admin can change a system admin' using errcode = '42501';
  end if;
  if new.is_test_account and (new.roster_name is distinct from old.roster_name or not old.is_test_account)
     and public.is_real_roster(new.roster_name) then
    raise exception 'a test manager cannot use a real shift-table name' using errcode = '23514';
  end if;
  if public.is_manager() then
    return new;
  end if;
  if new.role is distinct from old.role
     or new.can_patrol is distinct from old.can_patrol
     or new.can_lead_shift is distinct from old.can_lead_shift
     or (new.status is distinct from old.status
         and not (old.status = 'rejected' and new.status = 'pending' and new.id = auth.uid()))
     or new.email is distinct from old.email
     or new.roster_name is distinct from old.roster_name
     or (new.home_store_id is distinct from old.home_store_id and old.status <> 'pending') then
    raise exception 'only managers can change role, permissions, status, store or shift-table name' using errcode = '42501';
  end if;
  if new.full_name is distinct from old.full_name and coalesce(btrim(old.full_name), '') <> '' then
    raise exception 'only managers can change the full name' using errcode = '42501';
  end if;
  -- the person on duty may not remove the number while they are シフト担当 now or later
  if old.lead_phone is not null and new.lead_phone is null and public.has_lead_duty(old.roster_name) then
    raise exception 'lead_phone needed: you are シフト担当' using errcode = '23514';
  end if;
  return new;
end $function$;
