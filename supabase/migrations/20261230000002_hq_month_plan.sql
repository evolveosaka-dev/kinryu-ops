-- 本部の担当, month view (owner, 2026-12-30).
--   * hq_duty_days.is_sample = a day filled in as an example (🧪 テスト). 金龍本部 and 管理者 see it with a mark; while such
--     days are left (yesterday or later) hq_now() answers nothing, so no store is told to call somebody by mistake.
--     The mark goes away when the day is saved in the app, or for all days with finish_hq_sample(true).
--   * set_hq_cells() changes single times of several dates at once and leaves the other times of the day alone.
-- is_sample is not is_test: is_test rows belong to test accounts and are never seen by the real ones.

alter table public.hq_duty_days add column is_sample boolean not null default false;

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
  on conflict (business_date, is_test) do update
    set cells = excluded.cells, note = excluded.note, changed_by = excluded.changed_by, is_sample = false;
end $$;

/** [{ date, band, contact | null }]: only these times change. A 🧪 day stays 🧪 (its other times are still examples). */
create function public.set_hq_cells(p_items jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who text := public.hq_editor();
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'bad items' using errcode = '22023';
  end if;
  perform public.hq_check_people((select jsonb_agg(value -> 'contact') from jsonb_array_elements(p_items)));
  if exists (select 1 from jsonb_array_elements(p_items) x
              where x.value ->> 'date' is null
                 or not exists (select 1 from public.hq_duty_bands b where b.id::text = x.value ->> 'band' and b.is_test = public.is_test_account())) then
    raise exception 'bad items' using errcode = '22023';
  end if;
  insert into public.hq_duty_days (business_date, cells, changed_by, is_test)
  select (value ->> 'date')::date, jsonb_object_agg(value ->> 'band', value -> 'contact'), who, public.is_test_account()
    from jsonb_array_elements(p_items) group by 1
  on conflict (business_date, is_test) do update set cells = public.hq_duty_days.cells || excluded.cells, changed_by = excluded.changed_by;
end $$;

/** All 🧪 days: true = they are right (the mark goes away), false = delete them. Returns how many days. */
create function public.finish_hq_sample(p_keep boolean) returns int
language plpgsql security definer set search_path = ''
as $$
declare
  who text := public.hq_editor();
  n int;
begin
  if p_keep is null then
    raise exception 'bad value' using errcode = '22023';
  end if;
  if p_keep then
    update public.hq_duty_days set is_sample = false, changed_by = who where is_sample and is_test = public.is_test_account();
  else
    insert into public.audit_log (actor_id, table_name, row_id, action, diff)
    select auth.uid(), 'hq_duty_days', d.id, 'delete', to_jsonb(d) from public.hq_duty_days d where d.is_sample and d.is_test = public.is_test_account();
    delete from public.hq_duty_days where is_sample and is_test = public.is_test_account();
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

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
  -- 🧪 example days are left: the stores must not be told a wrong name
  if exists (select 1 from public.hq_duty_days d where d.is_sample and d.is_test = tst and d.business_date >= today - 1) then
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
  if now_id is null and nxt.contact_id is null then
    return; -- people are registered, but there is no plan for the coming week and no 予備
  end if;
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

do $$
declare f text;
begin
  foreach f in array array['set_hq_cells(jsonb)', 'finish_hq_sample(boolean)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
