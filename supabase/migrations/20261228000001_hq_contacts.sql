-- 本部の連絡先 (owner, 2026-12-28): who to call at 金龍本部 now and next.
--
--   * hq_contacts   = the managers of 金龍本部: name, job, work phone (only with their consent), LINE, 予備 (backup).
--   * hq_duty_bands = the weekly plan: time bands (e.g. 9:00–18:00), each with one person per weekday (0 = 日 … 6 = 土).
--   * hq_duty_days  = one changed date (somebody is off): band id → person or null.
--   * hq_call_log   = every tap on 電話 / LINE and the caller's answer (話せた / 出なかった).
-- Who sees what:
--   * 管理者 and 金龍本部 accounts (visitor): everything; both edit (hq_can_edit()).
--   * staff: only the names of the person on duty now and next (hq_now()).
--   * the 責任者 / サブ責任者 on duty at this minute: also the phone numbers (same rule as src/domain/storeLeads.ts).
-- Outside the bands, or when nobody is set, the 予備 person answers.
-- emergency_contacts is kept apart: every staff member reads its numbers, and 金龍本部 accounts cannot read it.

create function public.hq_can_edit() returns boolean
language sql stable security definer set search_path = ''
as $$ select public.is_manager() or public.is_visitor() $$;
revoke execute on function public.hq_can_edit() from public, anon;
grant execute on function public.hq_can_edit() to authenticated;

create table public.hq_contacts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 50),
  job text check (char_length(job) <= 100),
  phone text check (phone ~ '^\+?[0-9][0-9-]{8,16}[0-9]$'),
  line_ok boolean not null default false,
  consent boolean not null default false,
  is_backup boolean not null default false,
  sort_order int not null default 0,
  active boolean not null default true,
  changed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- no number is kept without the person's consent
  constraint hq_contacts_consent check (phone is null or consent)
);

create table public.hq_duty_bands (
  id uuid primary key default gen_random_uuid(),
  start_min int not null check (start_min between 0 and 1439),
  end_min int not null,
  days jsonb not null check (jsonb_typeof(days) = 'array' and jsonb_array_length(days) = 7),
  changed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_min > start_min and end_min <= start_min + 1440)
);

create table public.hq_duty_days (
  id uuid primary key default gen_random_uuid(),
  business_date date not null unique,
  cells jsonb not null check (jsonb_typeof(cells) = 'object'),
  note text check (char_length(note) <= 100),
  changed_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.hq_call_log (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references public.hq_contacts (id) on delete set null,
  contact_name text not null,
  method text not null check (method in ('phone', 'line')),
  user_id uuid references public.profiles (id) on delete set null,
  user_name text not null,
  at timestamptz not null default now(),
  result text check (result in ('reached', 'no_answer', 'sent', 'not_sent')),
  result_at timestamptz
);
create index hq_call_log_at on public.hq_call_log (at desc);

do $$
declare tb text;
begin
  foreach tb in array array['hq_contacts', 'hq_duty_bands', 'hq_duty_days', 'hq_call_log'] loop
    execute format('alter table public.%I enable row level security', tb);
    -- written only through the functions below
    execute format('revoke all on public.%I from anon, authenticated', tb);
    execute format('grant select on public.%I to authenticated', tb);
    if tb <> 'hq_call_log' then
      execute format('create policy %I on public.%I for select to authenticated using (public.hq_can_edit())', tb || '_select', tb);
      execute format('create trigger %I before update on public.%I for each row execute function public.set_updated_at()', tb || '_updated', tb);
      execute format('create trigger %I after update on public.%I for each row execute function public.write_audit()', tb || '_audit', tb);
    end if;
  end loop;
end $$;
create policy hq_call_log_select on public.hq_call_log for select to authenticated
  using (public.hq_can_edit() or user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- editing (管理者 and 金龍本部)
-- ---------------------------------------------------------------------------
create function public.hq_editor() returns text
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.hq_can_edit() then
    raise exception 'managers and 金龍本部 only' using errcode = '42501';
  end if;
  if public.is_test_account() then
    raise exception 'test account: read only (hq)' using errcode = '42501';
  end if;
  return (select coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.full_name), ''), '—') from public.profiles p where p.id = auth.uid());
end $$;
revoke execute on function public.hq_editor() from public, anon, authenticated;

create function public.save_hq_contact(p_id uuid, p_name text, p_job text, p_phone text, p_line_ok boolean,
                                       p_consent boolean, p_is_backup boolean, p_active boolean)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  who text := public.hq_editor();
  new_id uuid := p_id;
begin
  if p_id is null then
    insert into public.hq_contacts (name, job, phone, line_ok, consent, is_backup, active, sort_order, changed_by)
    values (btrim(p_name), nullif(btrim(p_job), ''), nullif(btrim(p_phone), ''), p_line_ok, p_consent, p_is_backup, p_active,
            (select coalesce(max(sort_order), 0) + 1 from public.hq_contacts), who)
    returning id into new_id;
  else
    update public.hq_contacts
       set name = btrim(p_name), job = nullif(btrim(p_job), ''), phone = nullif(btrim(p_phone), ''), line_ok = p_line_ok,
           consent = p_consent, is_backup = p_is_backup, active = p_active, changed_by = who
     where id = p_id;
    if not found then
      raise exception 'contact not found' using errcode = 'P0002';
    end if;
  end if;
  return new_id;
end $$;

/** every id of a jsonb list is null or an existing contact */
create function public.hq_check_people(p_ids jsonb) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from jsonb_array_elements_text(p_ids) x(v)
              where x.v is not null and not exists (select 1 from public.hq_contacts c where c.id::text = x.v)) then
    raise exception 'unknown_person' using errcode = '23514';
  end if;
end $$;
revoke execute on function public.hq_check_people(jsonb) from public, anon, authenticated;

/** The whole weekly plan: [{ id?, start_min, end_min, days: [7 × contact id | null] }]. Bands left out are removed. */
create function public.save_hq_week(p_bands jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who text := public.hq_editor();
  b jsonb;
  keep uuid[] := '{}';
  one uuid;
begin
  if jsonb_typeof(p_bands) is distinct from 'array' or jsonb_array_length(p_bands) > 6 then
    raise exception 'bad bands' using errcode = '22023';
  end if;
  -- the same time must not be covered twice (bands may run past midnight)
  if exists (
    select 1
      from (select ordinality n, (value ->> 'start_min')::int s, (value ->> 'end_min')::int e from jsonb_array_elements(p_bands) with ordinality) x
      join (select ordinality n, (value ->> 'start_min')::int s, (value ->> 'end_min')::int e from jsonb_array_elements(p_bands) with ordinality) y on x.n <> y.n
      cross join (values (-1440), (0), (1440)) k (d)
     where x.s < y.e + k.d and y.s + k.d < x.e
  ) then
    raise exception 'bands_overlap' using errcode = '23514';
  end if;
  for b in select value from jsonb_array_elements(p_bands) loop
    perform public.hq_check_people(b -> 'days');
    one := null;
    if b ->> 'id' is not null then
      update public.hq_duty_bands
         set start_min = (b ->> 'start_min')::int, end_min = (b ->> 'end_min')::int, days = b -> 'days', changed_by = who
       where id = (b ->> 'id')::uuid
      returning id into one;
    end if;
    if one is null then
      insert into public.hq_duty_bands (start_min, end_min, days, changed_by)
      values ((b ->> 'start_min')::int, (b ->> 'end_min')::int, b -> 'days', who)
      returning id into one;
    end if;
    keep := keep || one;
  end loop;
  insert into public.audit_log (actor_id, table_name, row_id, action, diff)
  select auth.uid(), 'hq_duty_bands', d.id, 'delete', to_jsonb(d) from public.hq_duty_bands d where d.id <> all (keep);
  delete from public.hq_duty_bands d where d.id <> all (keep);
end $$;

/** One date: { band id: contact id | null }; p_cells null = back to the weekly plan. */
create function public.set_hq_day(p_date date, p_cells jsonb, p_note text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who text := public.hq_editor();
begin
  if p_cells is null then
    insert into public.audit_log (actor_id, table_name, row_id, action, diff)
    select auth.uid(), 'hq_duty_days', d.id, 'delete', to_jsonb(d) from public.hq_duty_days d where d.business_date = p_date;
    delete from public.hq_duty_days where business_date = p_date;
    return;
  end if;
  perform public.hq_check_people(coalesce((select jsonb_agg(value) from jsonb_each(p_cells)), '[]'));
  insert into public.hq_duty_days (business_date, cells, note, changed_by)
  values (p_date, p_cells, nullif(btrim(p_note), ''), who)
  on conflict (business_date) do update set cells = excluded.cells, note = excluded.note, changed_by = excluded.changed_by;
end $$;

-- ---------------------------------------------------------------------------
-- reading
-- ---------------------------------------------------------------------------
/** date × band with the person (null = nobody, or the person is no longer active) */
create function public.hq_duty_rows(p_from date, p_to date)
returns table (business_date date, band_id uuid, start_min int, end_min int, contact_id uuid, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select g.d, b.id, b.start_min, b.end_min, c.id,
         (g.d::timestamp + make_interval(mins => b.start_min)) at time zone 'Asia/Tokyo',
         (g.d::timestamp + make_interval(mins => b.end_min)) at time zone 'Asia/Tokyo'
    from (select x::date as d from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') x) g
   cross join public.hq_duty_bands b
    left join public.hq_duty_days o on o.business_date = g.d
    left join public.hq_contacts c
      on c.active
     and c.id::text = case when o.cells ? b.id::text then o.cells ->> b.id::text else b.days ->> extract(dow from g.d)::int end
$$;
revoke execute on function public.hq_duty_rows(date, date) from public, anon, authenticated;

create function public.hq_schedule(p_from date, p_to date)
returns table (business_date date, band_id uuid, start_min int, end_min int, contact_id uuid)
language sql stable security definer set search_path = ''
as $$
  select r.business_date, r.band_id, r.start_min, r.end_min, r.contact_id
    from public.hq_duty_rows(p_from, least(p_to, p_from + 62)) r
   where public.hq_can_edit()
   order by r.business_date, r.start_min
$$;

/** Is the signed-in person the 責任者 or サブ責任者 at this minute? (same rule as src/domain/storeLeads.ts shiftDuty) */
create function public.is_store_lead_at(p_at timestamptz default now()) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  s record;
  m int;
  me text := public.my_roster_name();
  uid uuid := auth.uid();
  head record;
  sub record;
begin
  if not public.is_active() then
    return false;
  end if;
  select * into s from public.current_slot(p_at);
  m := floor(extract(epoch from (p_at at time zone 'Asia/Tokyo') - s.business_date::timestamp) / 60);

  select o.person_name as name, o.store_mark as store, o.profile_id as pid into head
    from public.lead_overrides o where o.business_date = s.business_date and o.shift = s.shift and o.lead_role = 'chief';
  if not found then
    select a.roster_name as name, a.store_mark as store, null::uuid as pid into head
      from public.shift_assignments a join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
     where a.business_date = s.business_date and a.shift = s.shift and a.start_min <= m and a.end_min > m
       and not public.is_test_roster(a.roster_name)
     order by (r.lead_role = 'chief') desc, coalesce(r.lead_rank, 999), a.start_min, a.roster_name limit 1;
  end if;
  if head.pid = uid or head.name = me then
    return true;
  end if;

  select o.person_name as name, o.profile_id as pid into sub
    from public.lead_overrides o
   where o.business_date = s.business_date and o.shift = s.shift and o.lead_role = 'sub'
     and o.store_mark is distinct from head.store and o.person_name is distinct from head.name;
  if not found then
    select a.roster_name as name, null::uuid as pid into sub
      from public.shift_assignments a join public.staff_roster r on r.name = a.roster_name and r.lead_role is not null
     where a.business_date = s.business_date and a.shift = s.shift and a.start_min <= m and a.end_min > m
       and a.store_mark in ('①', '⑤') and a.store_mark is distinct from head.store and a.roster_name is distinct from head.name
       and not public.is_test_roster(a.roster_name)
     order by (r.lead_role = 'sub') desc, coalesce(r.lead_rank, 999), a.start_min, a.roster_name limit 1;
  end if;
  return coalesce(sub.pid = uid or sub.name = me, false);
end $$;
revoke execute on function public.is_store_lead_at(timestamptz) from public, anon, authenticated;

/**
 * kind 'now' (0–1 row; name null = nobody), 'next' (0–1, another person, within 7 days), 'backup' (0–n).
 * No rows at all while no contact is registered. phone / can_call only for 管理者, 金龍本部 and the lead on duty.
 */
create function public.hq_now(p_at timestamptz default now())
returns table (kind text, contact_id uuid, name text, job text, phone text, line_ok boolean, starts_at timestamptz, ends_at timestamptz,
               from_backup boolean, can_call boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  today date := (p_at at time zone 'Asia/Tokyo')::date;
  calls boolean := public.hq_can_edit() or public.is_store_lead_at(p_at);
  cur record;
  nxt record;
  r record;
  now_id uuid;
  now_from timestamptz;
  now_to timestamptz;
  backup boolean := false;
begin
  if not (public.is_active() or public.is_visitor()) or not exists (select 1 from public.hq_contacts c where c.active) then
    return;
  end if;
  select * into cur from public.hq_duty_rows(today - 1, today) d
   where d.contact_id is not null and d.starts_at <= p_at and d.ends_at > p_at order by d.starts_at desc limit 1;
  if found then
    now_id := cur.contact_id; now_from := cur.starts_at; now_to := cur.ends_at;
    -- the same person goes on in the next band
    for r in select * from public.hq_duty_rows(today - 1, today + 1) d where d.starts_at >= cur.ends_at order by d.starts_at loop
      exit when r.contact_id is distinct from now_id or r.starts_at <> now_to;
      now_to := r.ends_at;
    end loop;
  else
    backup := true;
    select c.id into now_id from public.hq_contacts c where c.active and c.is_backup order by c.sort_order, c.name limit 1;
  end if;
  select * into nxt from public.hq_duty_rows(today - 1, today + 7) d
   where d.contact_id is not null and d.starts_at > p_at and (backup or d.contact_id <> now_id or d.starts_at > now_to)
   order by d.starts_at limit 1;
  if backup then
    now_to := nxt.starts_at;
  end if;

  return query
    select 'now', c.id, c.name, c.job, case when calls then c.phone end, c.line_ok, now_from, now_to, backup, calls
      from (select 1) one left join public.hq_contacts c on c.id = now_id;
  return query
    select 'next', c.id, c.name, c.job, case when calls then c.phone end, c.line_ok, nxt.starts_at, nxt.ends_at, false, calls
      from public.hq_contacts c where c.id = nxt.contact_id;
  return query
    select 'backup', c.id, c.name, c.job, case when calls then c.phone end, c.line_ok, null::timestamptz, null::timestamptz, true, calls
      from public.hq_contacts c where c.active and c.is_backup and c.id is distinct from now_id order by c.sort_order, c.name;
end $$;

-- ---------------------------------------------------------------------------
-- calls (管理者 and the 責任者 / サブ責任者 on duty)
-- ---------------------------------------------------------------------------
create function public.log_hq_call(p_contact uuid, p_method text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  c public.hq_contacts;
  new_id uuid;
begin
  if not (public.is_manager() or public.is_store_lead_at()) or public.is_test_account() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into c from public.hq_contacts where id = p_contact and active;
  if not found then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;
  if p_method is null or p_method not in ('phone', 'line') or (p_method = 'phone' and c.phone is null) or (p_method = 'line' and not c.line_ok) then
    raise exception 'bad method' using errcode = '22023';
  end if;
  insert into public.hq_call_log (contact_id, contact_name, method, user_id, user_name)
  select c.id, c.name, p_method, p.id, coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.full_name), ''), '—')
    from public.profiles p where p.id = auth.uid()
  returning id into new_id;
  return new_id;
end $$;

create function public.set_hq_call_result(p_id uuid, p_result text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.hq_call_log set result = p_result, result_at = now()
   where id = p_id and user_id = auth.uid() and at > now() - interval '12 hours'
     and p_result = any (case method when 'phone' then array['reached', 'no_answer'] else array['sent', 'not_sent'] end);
  if not found then
    raise exception 'not found' using errcode = 'P0002';
  end if;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'save_hq_contact(uuid, text, text, text, boolean, boolean, boolean, boolean)', 'save_hq_week(jsonb)', 'set_hq_day(date, jsonb, text)',
    'hq_schedule(date, date)', 'hq_now(timestamptz)', 'log_hq_call(uuid, text)', 'set_hq_call_result(uuid, text)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
