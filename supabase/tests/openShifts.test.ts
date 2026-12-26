// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Migration 20261226000001: 足りない日の募集 — list, 応募, approval, and what an import does with approved people.
let t: TestDb
let boss: string
let kita: string
let minami: string
let higashi: string
let tester: string

const month = '2031-01-01'
const row = (name: string, date: string, shift = 'middle', start = 1020, end = 1380) => ({ business_date: date, shift, roster_name: name, store_mark: '⑤', start_min: start, end_min: end, raw: 'x' })
const slot = (date: string, needed: number, shift = 'middle', start = 1020, end = 1380) => ({ business_date: date, shift, store_mark: '⑤', start_min: start, end_min: end, needed })
const table = [row('キタ', '2031-01-05'), row('ニシ', '2031-01-06')]
const imp = (rows: unknown[]) => t.admin(`select public.apply_shift_import($1, $2::jsonb, 'office365', null)`, [month, JSON.stringify(rows)])
const open = async (rows: unknown[]) => (await t.admin<{ n: number }>(`select public.apply_open_shifts($1, $2::jsonb) n`, [month, JSON.stringify(rows)]))[0]!.n
interface Item { id: string; business_date: string; free: number; applicants: number; my_application: string | null; my_status: string | null; problem: { problem: string } | null }
const list = (who: string) => t.as<Item>(who, `select id, business_date::text, free, applicants, my_application, my_status, problem from public.open_shift_list()`)
const apply = async (who: string, id: string) => (await t.as<{ x: string }>(who, `select public.apply_open_shift($1) x`, [id]))[0]!.x
const decide = (who: string, id: string, ok: boolean) => t.as(who, `select public.decide_open_shift($1, $2)`, [id, ok])
const names = async (date: string) => (await t.admin<{ n: string }>(`select roster_name n from public.shift_assignments where business_date = $1 order by 1`, [date])).map((r) => r.n)
const today = (d: string) => t.admin(`create or replace function public.tokyo_today() returns date language sql stable set search_path = '' as $$ select date '${d}' $$`)

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  boss = await t.createUser('boss@example.com')
  kita = await t.createUser('kita@example.com', { display_name: 'キタ' })
  minami = await t.createUser('minami@example.com', { display_name: 'ミナミ' })
  higashi = await t.createUser('higashi@example.com', { display_name: 'ヒガシ' })
  tester = await t.createUser('tester@example.com', { display_name: 'テスト' })
  await t.admin(`insert into public.staff_roster (name) values ('キタ'), ('ミナミ'), ('ヒガシ'), ('テスト用')`)
  for (const [id, name] of [[kita, 'キタ'], [minami, 'ミナミ'], [higashi, 'ヒガシ'], [tester, 'テスト用']] as const) await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id, name])
  await t.admin(`update public.profiles set is_test_account = true where id = $1`, [tester])
  for (const id of [boss, kita, minami]) await t.admin(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a')`, [id, `https://push.example/${id}`])
  await today('2030-12-26')
  await imp(table)
}, 60_000)

describe('足りない日の募集', () => {
  it('shift-sync writes the missing people; one notice per person and month', async () => {
    expect(await open([slot('2031-01-05', 1), slot('2031-01-07', 2), slot('2031-02-01', 3)])).toBe(3)
    expect(await open([slot('2031-01-05', 1), slot('2031-01-07', 2)])).toBe(3)
    expect(await t.admin(`select user_id, kind, data ->> 'n' n from public.push_queue where kind = 'open_shift' order by user_id`)).toEqual(
      [kita, minami].sort().map((user_id) => ({ user_id, kind: 'open_shift', n: '3' })),
    )
  })

  it('staff see all of them, with the reason when they cannot; nobody reads the tables', async () => {
    const mine = await list(kita)
    expect(mine.map((x) => [x.business_date, x.free, x.problem?.problem ?? null])).toEqual([['2031-01-05', 1, 'busy'], ['2031-01-07', 2, null]])
    await expect(t.as(kita, `select * from public.open_shifts`)).rejects.toThrow(/permission denied/)
    await expect(t.as(kita, `select public.apply_open_shifts('${month}', '[]')`)).rejects.toThrow(/permission denied/)
    await expect(t.as(null, `select * from public.open_shift_list()`)).rejects.toThrow(/permission denied/)
    expect(await t.as(kita, `select * from public.open_shift_admin()`)).toEqual([])
  })

  it('is hidden from staff before the 25th', async () => {
    const id = (await list(minami))[0]!.id
    await today('2030-12-24')
    expect(await list(minami)).toEqual([])
    await expect(apply(minami, id)).rejects.toThrow(/not open/)
    await today('2030-12-26')
  })

  it('応募 → 承認 puts the person in the shift table; places are not given twice', async () => {
    const [first] = await list(minami)
    await expect(apply(kita, first!.id)).rejects.toThrow(/busy/)
    await expect(apply(tester, first!.id)).rejects.toThrow(/test account/)
    const a = await apply(minami, first!.id)
    const b = await apply(higashi, first!.id)
    await expect(apply(minami, first!.id)).rejects.toThrow(/already applied/)
    expect((await t.admin(`select user_id, data ->> 'name' n from public.push_queue where kind = 'mgr_open' order by id`))[0]).toEqual({ user_id: boss, n: 'ミナミ' })
    await expect(decide(minami, a, true)).rejects.toThrow(/managers only/)
    await decide(boss, a, true)
    expect(await names('2031-01-05')).toEqual(['キタ', 'ミナミ'])
    // the last place is given: the other one is declined at once (20261226000002)
    await expect(decide(boss, b, true)).rejects.toThrow(/not open/)
    expect((await list(minami))[0]).toMatchObject({ business_date: '2031-01-05', free: 0, my_status: 'approved' })
    expect((await list(higashi)).map((x) => [x.business_date, x.my_status])).toEqual([['2031-01-05', 'declined'], ['2031-01-07', null]]) // the answer stays visible
    expect(await t.admin(`select data ->> 'ok' ok from public.push_queue where kind = 'open_decided'`)).toEqual([{ ok: 'true' }])
  })

  it('an import keeps the approved person, and does not count them twice once they are in the workbook', async () => {
    await imp(table)
    expect(await names('2031-01-05')).toEqual(['キタ', 'ミナミ'])
    expect(await open([slot('2031-01-05', 1), slot('2031-01-07', 2)])).toBe(2)
    await imp([...table, row('ミナミ', '2031-01-05')])
    expect(await names('2031-01-05')).toEqual(['キタ', 'ミナミ'])
    // somebody was typed in, two were missing after all
    expect(await open([slot('2031-01-05', 1), slot('2031-01-07', 2)])).toBe(3)
    await imp(table)
    expect(await open([slot('2031-01-05', 1), slot('2031-01-07', 2)])).toBe(2)
  })

  it('a manager takes the person out again; the place is free', async () => {
    const [x] = await t.admin<{ id: string }>(`select id from public.open_shift_applications where roster_name = 'ミナミ'`)
    await expect(t.as(kita, `select public.cancel_open_shift($1)`, [x!.id])).rejects.toThrow(/managers only/)
    await t.as(boss, `select public.cancel_open_shift($1)`, [x!.id])
    expect(await names('2031-01-05')).toEqual(['キタ'])
    await imp(table)
    expect(await names('2031-01-05')).toEqual(['キタ'])
    expect((await list(higashi))[0]).toMatchObject({ business_date: '2031-01-05', free: 1 })
  })

  it('28 hours a week, withdraw, close', async () => {
    await t.admin(`insert into public.staff_limits (roster_name, visa) values ('ヒガシ', 'student')`)
    const full = ['2031-01-06', '2031-01-08', '2031-01-09'].map((d) => row('ヒガシ', d, 'early', 420, 1020))
    await imp([...table, ...full])
    const seventh = (await list(higashi)).find((x) => x.business_date === '2031-01-07')!
    expect(seventh.problem?.problem).toBe('visa')
    await expect(apply(higashi, seventh.id)).rejects.toThrow(/cover_problem/)
    const id = await apply(minami, seventh.id)
    await t.as(minami, `select public.withdraw_open_shift($1)`, [id])
    expect((await list(minami)).find((x) => x.id === seventh.id)).toMatchObject({ my_status: null, applicants: 0 })
    await t.as(boss, `select public.close_open_shift($1, true)`, [seventh.id])
    expect((await list(minami)).some((x) => x.id === seventh.id)).toBe(false)
    expect((await t.as<{ id: string; closed: boolean }>(boss, `select id, closed from public.open_shift_admin()`)).find((x) => x.id === seventh.id)?.closed).toBe(true)
  })
})
