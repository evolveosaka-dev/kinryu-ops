-- Approved 足りない日の応募 → the person's cell in the monthly shift workbook on Office 365 (owner, 2026-12-26).
-- decide / cancel leave a wish here (excel_want), pg_cron calls shift-sync {"action":"cells"} every minute while one waits;
-- it writes only that one cell, under SharePoint's check-out. Off until app_kv open_excel_write = 'on'.
-- Also: when the last place is given, the others who applied are declined and told; staff see the answer in the app.

alter table public.open_shift_applications
  add column excel_want text check (excel_want in ('add', 'remove')),
  -- waiting (to be written) → writing → done; conflict = the cell has other content, no_column = name or day not in the sheet
  add column excel_state text check (excel_state in ('waiting', 'writing', 'done', 'conflict', 'no_column')),
  add column excel_at timestamptz,
  add column excel_next_at timestamptz,
  add column excel_error text,
  add column excel_file text;
create index open_shift_applications_excel on public.open_shift_applications (excel_state) where excel_state in ('waiting', 'writing');

/** The text of the cell, as it is typed in the workbook: ⑤17-23, ①22-5. */
create function public.open_shift_cell(o public.open_shifts) returns text
language sql immutable set search_path = ''
as $$ select o.store_mark || trim_scale(o.start_min / 60.0) || '-' || trim_scale((o.end_min / 60.0) % 24) $$;

/** The next cells to write (one month at a time); nothing while another run is writing. A run cut off is taken over after 5 minutes. */
create function public.claim_open_cells() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  m date;
  out jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('claim_open_cells'));
  -- its own mark: a cancel during the write turns 'writing' back into 'waiting'
  if exists (select 1 from public.app_kv where key = 'open_cells_running' and updated_at > now() - interval '5 minutes') then
    return null;
  end if;
  update public.open_shift_applications set excel_state = 'waiting' where excel_state = 'writing';
  select date_trunc('month', o.business_date)::date into m
  from public.open_shift_applications x join public.open_shifts o on o.id = x.open_shift_id
  where x.excel_state = 'waiting' and coalesce(x.excel_next_at, now()) <= now()
  order by coalesce(x.excel_next_at, x.decided_at) limit 1;
  if m is null then
    return null;
  end if;
  insert into public.app_kv (key, value, updated_at) values ('open_cells_running', m::text, now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  with c as (
    update public.open_shift_applications x set excel_state = 'writing', excel_at = now()
    from public.open_shifts o
    where o.id = x.open_shift_id and x.excel_state = 'waiting' and date_trunc('month', o.business_date)::date = m
    returning x.id, x.excel_want, x.roster_name, o.business_date, o.shift, public.open_shift_cell(o) as value
  )
  select jsonb_build_object('month', m, 'edits', jsonb_agg(jsonb_build_object('id', c.id, 'action', c.excel_want, 'business_date', c.business_date,
           'shift', c.shift, 'roster_name', c.roster_name, 'value', c.value))) into out from c;
  return out;
end $$;

/** What became of the claimed cells: p_states {id: done|conflict|no_column}; p_error = nothing written, try again in 3 minutes. */
create function public.finish_open_cells(p_edits jsonb, p_states jsonb, p_file text, p_error text) returns void
language sql security definer set search_path = ''
as $$
  delete from public.app_kv where key = 'open_cells_running';
  update public.open_shift_applications x
     set excel_state = case when p_error is not null then 'waiting' else coalesce(p_states ->> (e ->> 'id'), 'waiting') end,
         excel_at = now(), excel_file = coalesce(p_file, x.excel_file), excel_error = left(p_error, 200),
         excel_next_at = case when p_error is not null then now() + interval '3 minutes' end
    from jsonb_array_elements(p_edits) e
   -- decided again meanwhile: the new wish stays waiting
   where x.id = (e ->> 'id')::uuid and x.excel_state = 'writing' and x.excel_want = e ->> 'action'
$$;

/**
 * Called by shift-sync before a month is imported, with what the workbook says now. Returns the rows to leave out of the import
 * (cancelled in the app, still in the cell for a moment).
 *  - the person is in the table (also typed by hand) → done
 *  - another workbook is used from now on (テスト用 → the real one) → the cell is written there too
 *  - it was written in this workbook and somebody emptied it → the workbook wins: cancelled
 */
create function public.open_cells_before_import(p_month date, p_file text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  x record;
  found_row boolean;
begin
  for x in
    select a.id, a.roster_name, a.excel_want, a.excel_state, a.excel_at, a.excel_file, o as shift_row
    from public.open_shift_applications a join public.open_shifts o on o.id = a.open_shift_id
    where a.status = 'approved' and date_trunc('month', o.business_date)::date = p_month
    for update of a
  loop
    found_row := exists (select 1 from jsonb_array_elements(p_rows) r where r ->> 'roster_name' = x.roster_name
                         and (r ->> 'business_date')::date = (x.shift_row).business_date and r ->> 'shift' = (x.shift_row).shift);
    if found_row then
      if x.excel_state is distinct from 'writing' then
        update public.open_shift_applications set excel_want = 'add', excel_state = 'done', excel_file = p_file, excel_error = null,
               excel_at = case when excel_state = 'done' then excel_at else now() end where id = x.id;
      end if;
    elsif x.excel_state = 'done' and x.excel_file is distinct from p_file then
      update public.open_shift_applications set excel_state = 'waiting', excel_next_at = null where id = x.id;
    elsif x.excel_state = 'done' and x.excel_at < now() - interval '10 minutes' then
      update public.open_shift_applications set status = 'cancelled', decided_at = now(), excel_want = null, excel_state = null where id = x.id;
      perform public.queue_push(public.profile_of_roster(x.roster_name), 'open_decided',
                                public.open_shift_push_data(x.shift_row) || jsonb_build_object('ok', false, 'cancelled', true),
                                '/schedule', true, 'open-x|' || x.id || '|' || extract(epoch from now())::bigint);
    end if;
  end loop;
  return coalesce((select jsonb_agg(jsonb_build_object('roster_name', a.roster_name, 'business_date', o.business_date, 'shift', o.shift))
                   from public.open_shift_applications a join public.open_shifts o on o.id = a.open_shift_id
                   where a.excel_want = 'remove' and a.excel_state in ('waiting', 'writing')
                     and date_trunc('month', o.business_date)::date = p_month), '[]');
end $$;

create or replace function public.decide_open_shift(p_application uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  x public.open_shift_applications;
  o public.open_shifts;
  r record;
  bad jsonb;
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_profile(auth.uid()) then
    raise exception 'test account: read only' using errcode = '42501';
  end if;
  select * into x from public.open_shift_applications where id = p_application for update;
  if not found or x.status <> 'applied' then
    raise exception 'not open' using errcode = '22023';
  end if;
  -- two managers at once: one place is given once
  select * into o from public.open_shifts where id = x.open_shift_id for update;
  if p_approve then
    if public.open_shift_free(o.id) = 0 then
      raise exception 'no free place' using errcode = '22023';
    end if;
    bad := public.open_shift_problem(x.roster_name, o.id);
    if bad is not null then
      raise exception 'cover_problem:%', bad::text using errcode = '22023';
    end if;
  end if;
  update public.open_shift_applications
     set status = case when p_approve then 'approved' else 'declined' end, decided_by = auth.uid(), decided_at = now(),
         excel_want = case when p_approve then 'add' else excel_want end, excel_state = case when p_approve then 'waiting' else excel_state end,
         excel_next_at = null, excel_error = null
   where id = x.id;
  if p_approve then
    perform public.put_open_shift(x.id);
    perform public.check_visa_hours();
  end if;
  perform public.queue_push(public.profile_of_roster(x.roster_name), 'open_decided', public.open_shift_push_data(o) || jsonb_build_object('ok', p_approve),
                            case when p_approve then '/schedule' else '/absence?tab=recruit' end, p_approve, 'open-d|' || x.id || '|' || extract(epoch from now())::bigint);
  -- the last place is given: the others get their answer too
  if p_approve and public.open_shift_free(o.id) = 0 then
    for r in update public.open_shift_applications set status = 'declined', decided_by = auth.uid(), decided_at = now()
             where open_shift_id = o.id and status = 'applied' returning id, roster_name loop
      perform public.queue_push(public.profile_of_roster(r.roster_name), 'open_decided', public.open_shift_push_data(o) || jsonb_build_object('ok', false),
                                '/absence?tab=recruit', false, 'open-d|' || r.id || '|' || extract(epoch from now())::bigint);
    end loop;
  end if;
end $$;

create or replace function public.cancel_open_shift(p_application uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  x public.open_shift_applications;
  o public.open_shifts;
begin
  if not public.is_manager() then
    raise exception 'managers only' using errcode = '42501';
  end if;
  if public.is_test_profile(auth.uid()) then
    raise exception 'test account: read only' using errcode = '42501';
  end if;
  select * into x from public.open_shift_applications where id = p_application for update;
  if not found or x.status <> 'approved' then
    raise exception 'not approved' using errcode = '22023';
  end if;
  select * into o from public.open_shifts where id = x.open_shift_id;
  update public.open_shift_applications
     set status = 'cancelled', decided_by = auth.uid(), decided_at = now(), excel_next_at = null, excel_error = null,
         -- a cell the app never filled is left alone
         excel_want = case when excel_state in ('waiting', 'writing', 'done') then 'remove' end,
         excel_state = case when excel_state in ('waiting', 'writing', 'done') then 'waiting' end
   where id = x.id;
  -- by person and shift: after an import the row comes from the workbook and has no open_shift_id
  delete from public.shift_assignments where business_date = o.business_date and shift = o.shift and roster_name = x.roster_name;
  perform public.queue_push(public.profile_of_roster(x.roster_name), 'open_decided', public.open_shift_push_data(o) || jsonb_build_object('ok', false, 'cancelled', true),
                            '/schedule', true, 'open-c|' || x.id || '|' || extract(epoch from now())::bigint);
end $$;

-- staff: the answer stays visible for 7 days, also when the shift is full
drop function public.open_shift_list();
create function public.open_shift_list()
returns table (id uuid, business_date date, shift text, store_mark text, start_min int, end_min int, free int, applicants int,
               my_application uuid, my_status text, my_decided_at timestamptz, problem jsonb)
language sql stable security definer set search_path = ''
as $$
  with me as (select public.my_roster_name() as name where public.is_active())
  select o.id, o.business_date, o.shift, o.store_mark, o.start_min, o.end_min, public.open_shift_free(o.id),
         (select count(*)::int from public.open_shift_applications y where y.open_shift_id = o.id and y.status = 'applied'),
         x.id, x.status, x.decided_at,
         case when coalesce(x.status, '') not in ('applied', 'approved') then public.open_shift_problem(me.name, o.id) end
  from public.open_shifts o
  cross join me
  left join public.open_shift_applications x on x.open_shift_id = o.id and x.roster_name = me.name and x.status <> 'withdrawn'
  where me.name is not null and public.shift_visible(o.business_date)
    and public.shift_at(o.business_date, o.start_min) > now()
    and (public.open_shift_free(o.id) > 0 or x.status in ('applied', 'approved') or x.decided_at > now() - interval '7 days')
  order by o.business_date, o.start_min, o.store_mark
$$;

-- managers: how far the workbook is
create or replace function public.open_shift_admin()
returns table (id uuid, business_date date, shift text, store_mark text, start_min int, end_min int, needed int, free int, closed boolean, applications jsonb)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.business_date, o.shift, o.store_mark, o.start_min, o.end_min, o.needed, public.open_shift_free(o.id), o.closed,
         coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.roster_name, 'status', x.status, 'applied_at', x.applied_at,
                     'problem', case when x.status = 'applied' then public.open_shift_problem(x.roster_name, o.id) end,
                     'excel', x.excel_state, 'excel_error', x.excel_error, 'cell', public.open_shift_cell(o)) order by x.applied_at)
                   from public.open_shift_applications x where x.open_shift_id = o.id
                     and (x.status in ('applied', 'approved') or (x.status = 'cancelled' and x.excel_want = 'remove' and x.excel_state <> 'done'))), '[]')
  from public.open_shifts o
  where public.is_manager() and public.shift_at(o.business_date, o.end_min) > now()
    and (o.needed > 0 or exists (select 1 from public.open_shift_applications x where x.open_shift_id = o.id
           and (x.status in ('applied', 'approved') or (x.status = 'cancelled' and x.excel_want = 'remove' and x.excel_state <> 'done'))))
  order by o.business_date, o.start_min, o.store_mark
$$;

revoke execute on function public.open_shift_cell(public.open_shifts), public.claim_open_cells(), public.finish_open_cells(jsonb, jsonb, text, text),
  public.open_cells_before_import(date, text, jsonb) from public, anon, authenticated;
grant execute on function public.claim_open_cells(), public.finish_open_cells(jsonb, jsonb, text, text), public.open_cells_before_import(date, text, jsonb) to service_role;
revoke execute on function public.open_shift_list() from public, anon;
grant execute on function public.open_shift_list() to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('open-shift-excel', '* * * * *', $job$
      select net.http_post(
        url := replace((select decrypted_secret from vault.decrypted_secrets where name = 'sheets_sync_url'), '/sync-sheets', '/shift-sync'),
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sheets_sync_secret')),
        body := '{"action":"cells"}'::jsonb,
        timeout_milliseconds := 60000)
      where exists (select 1 from public.app_kv where key = 'open_excel_write' and value = 'on')
        and exists (select 1 from public.open_shift_applications
                    where (excel_state = 'waiting' and coalesce(excel_next_at, now()) <= now()) or (excel_state = 'writing' and excel_at < now() - interval '5 minutes'))
    $job$);
  end if;
end $$;
