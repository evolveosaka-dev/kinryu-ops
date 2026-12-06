-- シフト担当 + 金龍社 visitor accounts (owner, 2026-12-06; amends decision 13.2).
--
-- * シフト担当: one person per business date × shift (早番 / 中番 / 遅番) answers 金龍社 for BOTH stores.
--   Who may be chosen: an active person with a shift-table name who is a manager / admin or has the new flag
--   profiles.can_lead_shift, AND has registered profiles.lead_phone (金龍社 calls this number in an emergency).
-- * visitor (金龍社): role 'visitor' + status 'visitor'. The status is kept apart from 'active' on purpose:
--   every existing staff check (is_active(), `status = 'active'` inside RPCs, push recipients, pickers…)
--   refuses a visitor without touching those functions. A visitor sees only:
--     - 全店舗シフト (store_shift_month, shift_month_imported)
--     - シフト担当 of each shift (shift_leads_between); the phone number only for the shift running now
--       and the next one.
-- * Privacy notice version 2 (staff schedule + シフト担当's phone are shown to 金龍社): everyone accepts again.

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('staff', 'manager', 'admin', 'visitor'));
alter table public.profiles drop constraint if exists profiles_status_check;
alter table public.profiles add constraint profiles_status_check
  check (status in ('pending', 'active', 'inactive', 'rejected', 'visitor'));

alter table public.profiles
  add column can_lead_shift boolean not null default false,
  -- digits with optional hyphens / leading +, e.g. 090-1234-5678
  add column lead_phone text check (lead_phone ~ '^\+?[0-9][0-9-]{8,16}[0-9]$'),
  add column privacy_version smallint;

-- a visitor account is never an active staff account (and the other way round)
alter table public.profiles add constraint profiles_visitor_status
  check ((status = 'visitor') = (role = 'visitor' and status not in ('pending', 'inactive', 'rejected')));

-- everyone who accepted the first notice accepted version 1
update public.profiles set privacy_version = 1 where privacy_accepted_at is not null;

create or replace function public.guard_profile_update() returns trigger
language plpgsql set search_path = ''
as $$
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
end $$;

-- test accounts may also accept the notice again (privacy_version)
create or replace function public.guard_test_account_writes() returns trigger
language plpgsql set search_path = ''
as $$
declare
  me text := auth.uid()::text;
  owner_col text := case tg_table_name
    when 'chorei_records' then 'leader_id'
    when 'patrol_checks' then 'patroller_id'
    when 'chorei_notes' then 'author_id'
    when 'shift_requests' then 'user_id'
    when 'profiles' then 'id'
    when 'shift_changes' then 'requester_id'
    when 'shift_offers' then 'user_id'
    when 'incidents' then 'reporter_id'
    when 'lost_items' then 'reporter_id'
  end;
  free_profile_cols text[] := array['locale', 'display_name', 'privacy_accepted_at', 'privacy_version', 'updated_at'];
begin
  if me is null or not public.is_test_account() then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'shift_assignments'
     and (tg_op = 'INSERT' or (to_jsonb(old) ->> 'roster_name') = public.my_roster_name())
     and (tg_op = 'DELETE' or (to_jsonb(new) ->> 'roster_name') = public.my_roster_name()) then
    return coalesce(new, old);
  end if;
  if owner_col is not null
     and (tg_op = 'INSERT' or to_jsonb(old) ->> owner_col = me)
     and (tg_op = 'DELETE' or to_jsonb(new) ->> owner_col = me)
     and (tg_table_name <> 'profiles' or tg_op = 'UPDATE' and (to_jsonb(new) - free_profile_cols) = (to_jsonb(old) - free_profile_cols)) then
    return coalesce(new, old);
  end if;
  raise exception 'test account: read only (%)', tg_table_name using errcode = '42501';
end $$;

create function public.is_visitor() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.profiles where id = auth.uid() and status = 'visitor' and role = 'visitor') $$;
revoke execute on function public.is_visitor() from public, anon;
grant execute on function public.is_visitor() to authenticated;

-- ---------------------------------------------------------------------------
-- 全店舗シフト for 金龍社 too
-- ---------------------------------------------------------------------------
create or replace function public.store_shift_month(p_store_mark text, p_month date)
returns table (id uuid, roster_name text, business_date date, shift text, store_mark text, start_min int, end_min int, original_end_min int)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.roster_name, a.business_date, a.shift, a.store_mark, a.start_min, a.end_min, a.original_end_min
  from public.shift_assignments a
  where (public.is_active() or public.is_visitor())
    and a.month = p_month and a.store_mark = p_store_mark
    and (public.is_test_account() or not public.is_test_roster(a.roster_name))
  order by a.business_date, a.start_min, a.roster_name
$$;

-- whether a month's shift table is in the app (the month arrows of 全店舗シフト)
create function public.shift_month_imported(p_month date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select (public.is_active() or public.is_visitor())
     and exists (select 1 from public.shift_assignments where month = p_month)
$$;
revoke execute on function public.shift_month_imported(date) from public, anon;
grant execute on function public.shift_month_imported(date) to authenticated;

-- ---------------------------------------------------------------------------
-- シフト担当
-- ---------------------------------------------------------------------------
create table public.shift_leads (
  id uuid primary key default gen_random_uuid(),
  business_date date not null,
  shift text not null check (shift in ('early', 'middle', 'late')),
  roster_name text not null,
  set_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_date, shift)
);
alter table public.shift_leads enable row level security;
revoke all on public.shift_leads from anon;
-- read through shift_leads_between(); written only through set_shift_lead()
create policy shift_leads_select on public.shift_leads for select to authenticated using (public.is_manager());

create trigger shift_leads_updated before update on public.shift_leads for each row execute function public.set_updated_at();
create trigger shift_leads_audit after update on public.shift_leads for each row execute function public.write_audit();

-- シフト担当 from yesterday on (the profile guard runs as the user, who cannot read shift_leads)
create function public.has_lead_duty(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.shift_leads l
                  where l.roster_name = p_name and l.business_date >= (now() at time zone 'Asia/Tokyo')::date - 1)
$$;
revoke execute on function public.has_lead_duty(text) from public, anon;
grant execute on function public.has_lead_duty(text) to authenticated;

-- the shift running now (Asia/Tokyo; 早番 7:00–17:00, 中番 17:00–23:00, 遅番 23:00–7:00 = previous date)
create function public.current_slot(p_at timestamptz default now())
returns table (business_date date, shift text)
language sql stable set search_path = ''
as $$
  with t as (select (p_at at time zone 'Asia/Tokyo') as l)
  select case when l::time < time '07:00' then l::date - 1 else l::date end,
         case when l::time < time '07:00' then 'late'
              when l::time < time '17:00' then 'early'
              when l::time < time '23:00' then 'middle'
              else 'late' end
  from t
$$;

-- who may be シフト担当: active, on the shift table, manager / admin or can_lead_shift (test accounts only for testers)
create function public.lead_candidate(p_name text)
returns public.profiles
language sql stable security definer set search_path = ''
as $$
  select p.* from public.profiles p
   where p.roster_name = p_name and p.status = 'active'
     and (p.can_lead_shift or p.role in ('manager', 'admin'))
     and (not p.is_test_account or public.is_test_account())
   order by p.created_at
   limit 1
$$;
revoke execute on function public.lead_candidate(text) from public, anon, authenticated;

-- managers: set (p_name) or clear (null) the シフト担当 of one date × shift
create function public.set_shift_lead(p_date date, p_shift text, p_name text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who public.profiles;
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_account() then
    raise exception 'test account: read only (shift_leads)' using errcode = '42501';
  end if;
  if p_shift not in ('early', 'middle', 'late') then
    raise exception 'bad shift' using errcode = '22023';
  end if;
  if p_name is null then
    delete from public.shift_leads where business_date = p_date and shift = p_shift;
    return;
  end if;
  who := public.lead_candidate(p_name);
  if who.id is null then
    raise exception 'not_lead_candidate' using errcode = '23514';
  end if;
  if who.lead_phone is null then
    raise exception 'no_phone' using errcode = '23514';
  end if;
  insert into public.shift_leads (business_date, shift, roster_name, set_by)
  values (p_date, p_shift, p_name, auth.uid())
  on conflict (business_date, shift) do update
    set roster_name = excluded.roster_name, set_by = excluded.set_by
    where public.shift_leads.roster_name is distinct from excluded.roster_name;
end $$;
revoke execute on function public.set_shift_lead(date, text, text) from public, anon;
grant execute on function public.set_shift_lead(date, text, text) to authenticated;

-- シフト担当 per date × shift (at most 62 days). Staff, managers and 金龍社.
-- phone: managers always; the person themself; 金龍社 only for the shift running now and the next one.
create function public.shift_leads_between(p_from date, p_to date)
returns table (business_date date, shift text, roster_name text, phone text, is_now boolean, is_next boolean)
language sql stable security definer set search_path = ''
as $$
  with now_slot as (select * from public.current_slot()),
  next_slot as (
    select case n.shift when 'late' then n.business_date + 1 else n.business_date end as business_date,
           case n.shift when 'early' then 'middle' when 'middle' then 'late' else 'early' end as shift
      from now_slot n
  ),
  me as (
    select public.is_manager() as mgr, public.is_visitor() as visitor, public.my_roster_name() as name,
           public.is_active() or public.is_visitor() as allowed
  )
  select l.business_date, l.shift, l.roster_name,
         case
           when me.mgr or l.roster_name = me.name then p.lead_phone
           when me.visitor and ((l.business_date, l.shift) = (select business_date, shift from now_slot)
                                or (l.business_date, l.shift) = (select business_date, shift from next_slot)) then p.lead_phone
         end,
         (l.business_date, l.shift) = (select business_date, shift from now_slot),
         (l.business_date, l.shift) = (select business_date, shift from next_slot)
    from public.shift_leads l
    cross join me
    left join lateral (
      select q.lead_phone from public.profiles q
       where q.roster_name = l.roster_name and q.status = 'active'
       order by q.created_at limit 1
    ) p on true
   where me.allowed
     and p_to >= p_from and p_to - p_from <= 62
     and l.business_date between p_from and p_to
     and (public.is_test_account() or not public.is_test_roster(l.roster_name))
   order by l.business_date, case l.shift when 'early' then 1 when 'middle' then 2 else 3 end
$$;
revoke execute on function public.shift_leads_between(date, date) from public, anon;
grant execute on function public.shift_leads_between(date, date) to authenticated;
