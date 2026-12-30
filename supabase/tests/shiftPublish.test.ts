// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Migration 20261222000003: month M is shown to staff from the 25th of M-1; waiting シフト希望 go to new accounts.
let t: TestDb
let boss: string
let kita: string
let minami: string
let guest: string

/** Freeze "today" (Tokyo) for the visibility rule. */
const today = (d: string) => t.admin(`create or replace function public.tokyo_today() returns date language sql stable set search_path = '' as $$ select date '${d}' $$`)
const count = async (who: string, sql: string) => (await t.as<{ n: number }>(who, `select count(*)::int as n from ${sql}`))[0]!.n

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  boss = await t.createUser('boss@example.com')
  kita = await t.createUser('kita@example.com', { display_name: 'キタ' })
  minami = await t.createUser('minami@example.com', { display_name: 'ミナミ' })
  guest = await t.createUser('guest@example.com', { display_name: 'ゲスト' })
  for (const [id, name] of [[kita, 'キタ'], [minami, 'ミナミ']] as const) await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id, name])
  await t.admin(`update public.profiles set role = 'visitor', status = 'visitor' where id = $1`, [guest])
  const row = (name: string, date: string) => ({ business_date: date, shift: 'early', roster_name: name, store_mark: '⑤', start_min: 420, end_min: 1020, raw: '⑤7-17' })
  const imp = (month: string, rows: unknown[]) => t.admin(`select public.apply_shift_import($1, $2::jsonb, 'office365', null)`, [month, JSON.stringify(rows)])
  await imp('2030-12-01', [row('キタ', '2030-12-30')])
  await imp('2031-01-01', [row('キタ', '2031-01-05'), row('ミナミ', '2031-01-05')])
  await imp('2031-01-01', [row('キタ', '2031-01-05'), row('ミナミ', '2031-01-05'), row('キタ', '2031-01-06')])
  await t.admin(`update public.staff_roster set lead_role = 'chief', lead_rank = 1 where name = 'キタ'`)
}, 60_000)

describe('the next month is shown to staff on the 25th', () => {
  it('knows the day', async () => {
    expect(await t.admin(`select public.shift_visible_from('2031-01-31')::text a, public.shift_visible_from('2031-03-01')::text b`)).toEqual([{ a: '2030-12-25', b: '2031-02-25' }])
  })

  const reads = async (who: string) => ({
    own: await count(who, `public.shift_assignments where month = '2031-01-01'`),
    store: await count(who, `public.store_shift_month('⑤', '2031-01-01')`),
    imported: (await t.as<{ x: boolean }>(who, `select public.shift_month_imported('2031-01-01') x`))[0]!.x,
    leads: await count(who, `public.store_leads_between('2031-01-01', '2031-01-31')`),
    coworkers: await count(who, `public.shift_coworkers('2031-01-05', 'early')`),
  })

  it('hides it from staff on the 24th, not from managers', async () => {
    await today('2030-12-24')
    expect(await reads(kita)).toEqual({ own: 0, store: 0, imported: false, leads: 0, coworkers: 0 })
    expect(await reads(guest)).toEqual({ own: 0, store: 0, imported: false, leads: 0, coworkers: 0 })
    expect(await reads(boss)).toMatchObject({ own: 3, store: 3, imported: true, leads: 2 })
    // the month that is running stays visible
    expect(await count(kita, `public.shift_assignments where month = '2030-12-01'`)).toBe(1)
    expect(await count(kita, `public.store_shift_month('⑤', '2030-12-01')`)).toBe(1)
    await expect(t.as(kita, `select * from public.available_covers('2031-01-05', 'early')`)).rejects.toThrow(/no such shift/)
  })

  it('shows it from the 25th; earlier corrections are no news', async () => {
    await today('2030-12-25')
    expect(await reads(kita)).toEqual({ own: 2, store: 3, imported: true, leads: 2, coworkers: 1 })
    // 金龍本部 never reads the shift table (2026-12-30)
    expect(await reads(guest)).toEqual({ own: 0, store: 0, imported: false, leads: 0, coworkers: 0 })
    expect(await count(kita, `public.my_shift_changes(7)`)).toBe(0)
  })
})

describe('シフト希望 from outside the app', () => {
  it('goes to the account with the e-mail or the shift-table name, once it is active, without mails', async () => {
    await t.admin(`insert into public.shift_request_imports (month, form_name, emails, roster_name, shifts, days, submitted_at) values
      ('2031-01-01', 'A', '{kita@example.com}', null, '{early}', '{"2031-01-05":{"early":"full"}}', '2030-12-18T10:00Z'),
      ('2031-01-01', 'B', '{other@example.com}', 'ヒガシ', '{late}', '{}', '2030-12-19T10:00Z'),
      ('2031-01-01', 'C', '{minami@example.com}', null, '{late}', '{}', '2030-12-19T10:00Z')`)
    await t.admin(`insert into public.shift_requests (user_id, month, shifts) values ($1, '2031-01-01', '{middle}')`, [minami])
    const mails = async () => (await t.admin<{ n: number }>(`select count(*)::int n from public.notify_events where ref_table = 'shift_requests'`))[0]!.n
    const before = await mails()
    await t.admin(`select public.claim_shift_request_imports()`)
    expect(await t.as(kita, `select shifts, days, submitted_at::text like '2030-12-18%' as at from public.shift_requests`)).toEqual([{ shifts: ['early'], days: { '2031-01-05': { early: 'full' } }, at: true }])
    // sent in the app: kept
    expect(await t.as(minami, `select shifts from public.shift_requests`)).toEqual([{ shifts: ['middle'] }])
    const higashi = await t.createUser('higashi@example.com', { display_name: 'ヒガシ' })
    expect(await t.admin(`select 1 from public.shift_requests where user_id = $1`, [higashi])).toEqual([])
    await t.as(boss, `update public.profiles set status = 'active', roster_name = 'ヒガシ' where id = $1`, [higashi])
    expect(await t.as(higashi, `select shifts from public.shift_requests`)).toEqual([{ shifts: ['late'] }])
    expect(await mails()).toBe(before)
  })

  it('is closed to the app', async () => {
    await expect(t.as(boss, `select * from public.shift_request_imports`)).rejects.toThrow(/permission denied/)
    await expect(t.as(kita, `select public.claim_shift_request_imports()`)).rejects.toThrow(/permission denied/)
  })
})
