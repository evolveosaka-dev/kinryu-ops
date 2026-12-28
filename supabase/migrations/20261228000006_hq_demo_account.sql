-- Demo account of 金龍本部 (role visitor + is_test_account; owner, 2026-12-28, for presentations): it may confirm,
-- answer and close 🧪 test reports. Real reports stay read-only for it, so no store thinks that 本部 has answered.
create or replace function public.hq_report_lock(p_id uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  side text := public.hq_report_side(p_id);
begin
  if side is null or (public.is_test_account() and not (select r.is_test from public.hq_reports r where r.id = p_id)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform 1 from public.hq_reports where id = p_id for update;
  return side;
end $$;
revoke execute on function public.hq_report_lock(uuid) from public, anon, authenticated;
