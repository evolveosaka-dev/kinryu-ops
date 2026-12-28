-- 本部の担当 of test accounts (owner, 2026-12-28): the 金龍本部 demo account may enter people, numbers and the duty plan.
-- Everything a test account enters is marked is_test: test accounts see and change only those rows, everybody else
-- only the real ones, so the stores never see (or call) a demo person. Calls of real people are hidden from test accounts.

alter table public.hq_contacts add column is_test boolean not null default false;
alter table public.hq_duty_bands add column is_test boolean not null default false;
alter table public.hq_duty_days add column is_test boolean not null default false;
alter table public.hq_duty_days drop constraint hq_duty_days_business_date_key;
alter table public.hq_duty_days add constraint hq_duty_days_date_key unique (business_date, is_test);

do $$
declare tb text;
begin
  foreach tb in array array['hq_contacts', 'hq_duty_bands', 'hq_duty_days'] loop
    execute format('drop policy %I on public.%I', tb || '_select', tb);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.hq_can_edit()) and is_test = (select public.is_test_account()))', tb || '_select', tb);
  end loop;
end $$;
drop policy hq_call_log_select on public.hq_call_log;
create policy hq_call_log_select on public.hq_call_log for select to authenticated
  using ((public.hq_can_edit() and not public.is_test_account()) or user_id = auth.uid());

create or replace function public.hq_editor() returns text
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.hq_can_edit() then
    raise exception 'managers and 金龍本部 only' using errcode = '42501';
  end if;
  return (select coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.full_name), ''), '—') from public.profiles p where p.id = auth.uid());
end $$;

create or replace function public.save_hq_contact(p_id uuid, p_name text, p_job text, p_phone text, p_line_ok boolean,
                                       p_consent boolean, p_is_backup boolean, p_active boolean)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  who text := public.hq_editor();
  new_id uuid := p_id;
begin
  if p_id is null then
    insert into public.hq_contacts (name, job, phone, line_ok, consent, is_backup, active, sort_order, changed_by, is_test)
    values (btrim(p_name), nullif(btrim(p_job), ''), nullif(btrim(p_phone), ''), p_line_ok, p_consent, p_is_backup, p_active,
            (select coalesce(max(sort_order), 0) + 1 from public.hq_contacts), who, public.is_test_account())
    returning id into new_id;
  else
    update public.hq_contacts
       set name = btrim(p_name), job = nullif(btrim(p_job), ''), phone = nullif(btrim(p_phone), ''), line_ok = p_line_ok,
           consent = p_consent, is_backup = p_is_backup, active = p_active, changed_by = who
     where id = p_id and is_test = public.is_test_account();
    if not found then
      raise exception 'contact not found' using errcode = 'P0002';
    end if;
  end if;
  return new_id;
end $$;

create or replace function public.hq_check_people(p_ids jsonb) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from jsonb_array_elements_text(p_ids) x(v)
              where x.v is not null and not exists (select 1 from public.hq_contacts c where c.id::text = x.v and c.is_test = public.is_test_account())) then
    raise exception 'unknown_person' using errcode = '23514';
  end if;
end $$;

create or replace function public.save_hq_week(p_bands jsonb) returns void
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
       where id = (b ->> 'id')::uuid and is_test = public.is_test_account()
      returning id into one;
    end if;
    if one is null then
      insert into public.hq_duty_bands (start_min, end_min, days, changed_by, is_test)
      values ((b ->> 'start_min')::int, (b ->> 'end_min')::int, b -> 'days', who, public.is_test_account())
      returning id into one;
    end if;
    keep := keep || one;
  end loop;
  insert into public.audit_log (actor_id, table_name, row_id, action, diff)
  select auth.uid(), 'hq_duty_bands', d.id, 'delete', to_jsonb(d) from public.hq_duty_bands d where d.id <> all (keep) and d.is_test = public.is_test_account();
  delete from public.hq_duty_bands d where d.id <> all (keep) and d.is_test = public.is_test_account();
end $$;

create or replace function public.set_hq_day(p_date date, p_cells jsonb, p_note text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who text := public.hq_editor();
begin
  if p_cells is null then
    insert into public.audit_log (actor_id, table_name, row_id, action, diff)
    select auth.uid(), 'hq_duty_days', d.id, 'delete', to_jsonb(d) from public.hq_duty_days d where d.business_date = p_date and d.is_test = public.is_test_account();
    delete from public.hq_duty_days where business_date = p_date and is_test = public.is_test_account();
    return;
  end if;
  perform public.hq_check_people(coalesce((select jsonb_agg(value) from jsonb_each(p_cells)), '[]'));
  insert into public.hq_duty_days (business_date, cells, note, changed_by, is_test)
  values (p_date, p_cells, nullif(btrim(p_note), ''), who, public.is_test_account())
  on conflict (business_date, is_test) do update set cells = excluded.cells, note = excluded.note, changed_by = excluded.changed_by;
end $$;

create or replace function public.hq_duty_rows(p_from date, p_to date)
returns table (business_date date, band_id uuid, start_min int, end_min int, contact_id uuid, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select g.d, b.id, b.start_min, b.end_min, c.id,
         (g.d::timestamp + make_interval(mins => b.start_min)) at time zone 'Asia/Tokyo',
         (g.d::timestamp + make_interval(mins => b.end_min)) at time zone 'Asia/Tokyo'
    from (select x::date as d from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') x) g
   cross join public.hq_duty_bands b
    left join public.hq_duty_days o on o.business_date = g.d and o.is_test = b.is_test
    left join public.hq_contacts c
      on c.active and c.is_test = b.is_test
     and c.id::text = case when o.cells ? b.id::text then o.cells ->> b.id::text else b.days ->> extract(dow from g.d)::int end
   where b.is_test = public.is_test_account()
$$;

create or replace function public.hq_now(p_at timestamptz default now())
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
  tst boolean := public.is_test_account(); -- test accounts: only their own people
begin
  if not (public.is_active() or public.is_visitor()) or not exists (select 1 from public.hq_contacts c where c.active and c.is_test = tst) then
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
    select c.id into now_id from public.hq_contacts c where c.active and c.is_test = tst and c.is_backup order by c.sort_order, c.name limit 1;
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
      from public.hq_contacts c where c.active and c.is_test = tst and c.is_backup and c.id is distinct from now_id order by c.sort_order, c.name;
end $$;
