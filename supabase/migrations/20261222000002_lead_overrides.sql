-- 責任者 / サブ責任者 chosen by a manager for one date × shift (owner, 2026-12-22).
--
-- When the shift table leaves a store without 責任者 / サブ責任者 (不在), a manager picks someone in the app:
--   * one row per date × shift × role ('chief' = 責任者 of both stores, 'sub' = サブ責任者 of the other store),
--     with the store the person runs and their name (a shift-table name, or any active account such as a
--     管理者 who is not in the shift table).
--   * the choice covers the whole shift and wins over the automatic rule (src/domain/storeLeads.ts).
--   * store_leads_between() now returns these rows too (manual = true) and, for every row, the account of the
--     person (profile_id) so the app can open a 1-to-1 message.
--   * phone: a chosen person who does NOT work that date × shift in the shift table (e.g. 権社長) is called on
--     their own phone (profiles.lead_phone, owner 2026-12-22); someone working at a store is called at the store.
-- The shift workbook's formula columns do not know these choices (app only).

create table public.lead_overrides (
  id uuid primary key default gen_random_uuid(),
  business_date date not null,
  shift text not null check (shift in ('early', 'middle', 'late')),
  lead_role text not null check (lead_role in ('chief', 'sub')),
  store_mark text not null check (store_mark in ('①', '⑤')),
  person_name text not null check (char_length(btrim(person_name)) between 1 and 60),
  profile_id uuid references public.profiles (id) on delete set null,
  set_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_date, shift, lead_role)
);
alter table public.lead_overrides enable row level security;
revoke all on public.lead_overrides from anon;
-- read through store_leads_between(); written only through set_lead_override()
create policy lead_overrides_select on public.lead_overrides for select to authenticated using (public.is_manager());

create trigger lead_overrides_updated before update on public.lead_overrides for each row execute function public.set_updated_at();
create trigger lead_overrides_audit after update on public.lead_overrides for each row execute function public.write_audit();

-- ---------------------------------------------------------------------------
-- set / clear (managers, not test accounts)
-- ---------------------------------------------------------------------------
create function public.set_lead_override(p_date date, p_shift text, p_role text, p_store text, p_name text, p_profile uuid default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who public.profiles;
  nm text := nullif(btrim(coalesce(p_name, '')), '');
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_account() then
    raise exception 'test account: read only (lead_overrides)' using errcode = '42501';
  end if;
  if p_shift not in ('early', 'middle', 'late') or p_role not in ('chief', 'sub') then
    raise exception 'bad shift or role' using errcode = '22023';
  end if;
  if nm is null and p_profile is null then
    delete from public.lead_overrides where business_date = p_date and shift = p_shift and lead_role = p_role;
    return;
  end if;
  if p_store not in ('①', '⑤') then
    raise exception 'bad store' using errcode = '22023';
  end if;
  if p_profile is not null then
    select * into who from public.profiles p where p.id = p_profile and p.status = 'active' and not p.is_test_account;
    if who.id is null then
      raise exception 'unknown_person' using errcode = '23514';
    end if;
    nm := coalesce(who.roster_name, nullif(btrim(who.display_name), ''), who.full_name);
  elsif not exists (select 1 from public.staff_roster r where r.name = nm) then
    raise exception 'unknown_person' using errcode = '23514';
  else
    select * into who from public.profiles p
     where p.roster_name = nm and p.status = 'active' and not p.is_test_account
     order by p.created_at limit 1;
  end if;
  insert into public.lead_overrides (business_date, shift, lead_role, store_mark, person_name, profile_id, set_by)
  values (p_date, p_shift, p_role, p_store, nm, who.id, auth.uid())
  on conflict (business_date, shift, lead_role) do update
    set store_mark = excluded.store_mark, person_name = excluded.person_name,
        profile_id = excluded.profile_id, set_by = excluded.set_by;
end $$;
revoke execute on function public.set_lead_override(date, text, text, text, text, uuid) from public, anon;
grant execute on function public.set_lead_override(date, text, text, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- accounts a manager may choose besides the people of the shift (管理者 first)
-- ---------------------------------------------------------------------------
create function public.lead_pick_accounts()
returns table (id uuid, display_name text, full_name text, roster_name text, role text)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.display_name, p.full_name, p.roster_name, p.role
    from public.profiles p
   where public.is_manager()
     and p.status = 'active'
     and (not p.is_test_account or public.is_test_account())
   order by case when p.role in ('manager', 'admin') then 0 else 1 end, p.display_name
$$;
revoke execute on function public.lead_pick_accounts() from public, anon;
grant execute on function public.lead_pick_accounts() to authenticated;

-- ---------------------------------------------------------------------------
-- store_leads_between: + manual rows, + profile_id (for 1-to-1 messages)
-- ---------------------------------------------------------------------------
drop function public.store_leads_between(date, date);
create function public.store_leads_between(p_from date, p_to date)
returns table (business_date date, shift text, store_mark text, roster_name text, start_min int, end_min int,
               lead_role text, lead_rank smallint, manual boolean, profile_id uuid, phone text)
language sql stable security definer set search_path = ''
as $$
  select * from (
    select a.business_date, a.shift, a.store_mark, a.roster_name, a.start_min, a.end_min, r.lead_role, r.lead_rank,
           false as manual,
           (select p.id from public.profiles p
             where p.roster_name = a.roster_name and p.status = 'active'
               and (not p.is_test_account or public.is_test_account())
             order by p.created_at limit 1) as profile_id,
           null::text as phone
      from public.shift_assignments a
      join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
     where a.business_date between p_from and p_to
       and (public.is_test_account() or not public.is_test_roster(a.roster_name))
    union all
    select o.business_date, o.shift, o.store_mark, o.person_name,
           case o.shift when 'early' then 420 when 'middle' then 1020 else 1380 end,
           case o.shift when 'early' then 1020 when 'middle' then 1380 else 1860 end,
           o.lead_role, null::smallint, true, o.profile_id,
           case when not exists (select 1 from public.shift_assignments a
                                  where a.business_date = o.business_date and a.shift = o.shift
                                    and a.roster_name = coalesce(p.roster_name, o.person_name))
                then p.lead_phone end
      from public.lead_overrides o
      left join public.profiles p on p.id = o.profile_id
     where o.business_date between p_from and p_to
  ) x
   where (public.is_active() or public.is_visitor())
     and p_to >= p_from and p_to - p_from <= 62
   order by x.business_date, x.shift, x.store_mark, x.start_min, x.roster_name
$$;
revoke execute on function public.store_leads_between(date, date) from public, anon;
grant execute on function public.store_leads_between(date, date) to authenticated;
