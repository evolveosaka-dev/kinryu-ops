-- 有給 / KOT links: people who left and were settled are hidden (owner 2026-11-03: ドゥミドゥ チャマット,
-- カスン バンダーラ, ルオン ヴァン トゥアン left and their 有給 was paid). hidden_at survives kot-sync (the upsert does
-- not send it); kot-sync also hides people KOT no longer lists as in service. System Admin only. Idempotent.

alter table public.kot_employees add column if not exists hidden_at timestamptz;
alter table public.kot_employees add column if not exists hidden_note text;

drop policy if exists kot_employees_hide on public.kot_employees;
create policy kot_employees_hide on public.kot_employees for update to authenticated
  using (public.is_payroll_admin()) with check (public.is_payroll_admin());
revoke update on public.kot_employees from authenticated;
grant update (hidden_at, hidden_note) on public.kot_employees to authenticated;

update public.kot_employees
set hidden_at = now(), hidden_note = '退職・有給清算済み（2026-11-03 オーナー）'
where code in ('1-331', '5-363', '5-101') and hidden_at is null;

-- a hidden person is not linked automatically again
create or replace function public.refresh_kot_links_skip_hidden() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from public.kot_employees e where e.code = new.kot_code and e.hidden_at is not null) and new.method <> 'manual' then
    return null;
  end if;
  return new;
end $$;
drop trigger if exists kot_links_skip_hidden on public.kot_links;
create trigger kot_links_skip_hidden before insert on public.kot_links
  for each row execute function public.refresh_kot_links_skip_hidden();

delete from public.kot_links l using public.kot_employees e
where e.code = l.kot_code and e.hidden_at is not null and l.method <> 'manual';
