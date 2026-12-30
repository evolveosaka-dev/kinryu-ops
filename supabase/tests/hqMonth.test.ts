// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// 本部の担当, month view (migration 20261230000002).
let t: TestDb
let manager: string
let staff: string
let visitor: string
let demo: string
let a: string
let b: string
let day: string
let night: string
const now = async (u: string, at = '2027-01-04 14:00+09') => (await t.as<{ n: string }>(u, `select kind || ':' || coalesce(name, '-') as n from public.hq_now($1)`, [at])).map((r) => r.n)
const cells = (u: string, items: object[]) => t.as(u, `select public.set_hq_cells($1)`, [JSON.stringify(items)])
const plan = async (d: string) => (await t.as<{ contact_id: string | null }>(visitor, `select contact_id from public.hq_schedule($1, $1)`, [d])).map((r) => r.contact_id)
const samples = async () => (await t.as<{ d: string }>(visitor, `select business_date::text as d from public.hq_duty_days where is_sample order by 1`)).map((r) => r.d)

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  manager = await t.createUser('boss@example.com', { display_name: 'ボス' })
  staff = await t.createUser('staff@example.com')
  await t.admin(`update public.profiles set status = 'active' where id = $1`, [staff])
  visitor = await t.createUser('kinryu@example.com', { display_name: '本部さん' })
  demo = await t.createUser('demo@example.com', { display_name: 'デモ' })
  await t.admin(`update public.profiles set role = 'visitor', status = 'visitor', is_test_account = (id = $2) where id in ($1, $2)`, [visitor, demo])
  const person = async (name: string) => (await t.as<{ id: string }>(visitor, `select public.save_hq_contact(null, $1, null, null, false, false, false, true) as id`, [name]))[0]!.id
  a = await person('A')
  b = await person('B')
  const none = Array(7).fill(null)
  await t.as(visitor, `select public.save_hq_week($1)`, [JSON.stringify([{ start_min: 480, end_min: 1020, days: none }, { start_min: 1380, end_min: 1920, days: none }])])
  ;[day, night] = (await t.as<{ id: string }>(visitor, `select id from public.hq_duty_bands order by start_min`)).map((r) => r.id) as [string, string]
}, 60_000)

describe('本部の担当, month', () => {
  it('stores see no card while there are people but no plan', async () => {
    expect(await now(staff)).toEqual([])
  })

  it('changes single times and leaves the rest of the day alone', async () => {
    await cells(visitor, [{ date: '2027-01-04', band: day, contact: a }, { date: '2027-01-04', band: night, contact: b }, { date: '2027-01-05', band: day, contact: a }])
    await cells(manager, [{ date: '2027-01-04', band: night, contact: null }])
    expect(await plan('2027-01-04')).toEqual([a, null])
    expect(await plan('2027-01-05')).toEqual([a, null])
    expect(await now(staff)).toEqual(['now:A', 'next:A'])
  })

  it('refuses staff, unknown people, unknown times, and the demo touching real times', async () => {
    const item = { date: '2027-01-06', band: day, contact: a }
    await expect(cells(staff, [item])).rejects.toThrow(/金龍本部 only/)
    await expect(cells(visitor, [{ ...item, contact: manager }])).rejects.toThrow(/unknown_person/)
    await expect(cells(visitor, [{ ...item, band: manager }])).rejects.toThrow(/bad items/)
    await expect(cells(visitor, [])).rejects.toThrow(/bad items/)
    await expect(cells(demo, [{ ...item, contact: null }])).rejects.toThrow(/bad items/)
    await expect(t.as(staff, `select public.finish_hq_sample(false)`)).rejects.toThrow(/金龍本部 only/)
    expect(await plan('2027-01-06')).toEqual([null, null])
  })

  it('example days: hidden from the stores, corrected by saving the day, then kept or deleted', async () => {
    const fill = () =>
      t.admin(
        `insert into public.hq_duty_days (business_date, cells, changed_by, is_sample)
         select d::date, jsonb_build_object($1::text, $2::text), 'テスト', true from generate_series('2027-01-07'::timestamp, '2027-01-09', '1 day') d
         on conflict (business_date, is_test) do update set is_sample = true`,
        [day, b],
      )
    await fill()
    expect(await now(staff)).toEqual([])
    expect(await now(manager)).toEqual([])
    // one time changed: the other times of that day are still examples
    await cells(visitor, [{ date: '2027-01-07', band: night, contact: a }])
    expect(await samples()).toEqual(['2027-01-07', '2027-01-08', '2027-01-09'])
    await t.as(visitor, `select public.set_hq_day('2027-01-07', $1)`, [JSON.stringify({ [day]: a, [night]: b })])
    expect(await samples()).toEqual(['2027-01-08', '2027-01-09'])
    // the demo account has its own examples
    expect(await t.as(demo, `select public.finish_hq_sample(false) as n`)).toEqual([{ n: 0 }])
    expect(await t.as(visitor, `select public.finish_hq_sample(false) as n`)).toEqual([{ n: 2 }])
    expect(await plan('2027-01-07')).toEqual([a, b])
    expect(await plan('2027-01-08')).toEqual([null, null])
    expect(await now(staff)).toEqual(['now:A', 'next:A'])

    await fill()
    expect(await t.as(visitor, `select public.finish_hq_sample(true) as n`)).toEqual([{ n: 3 }])
    expect(await samples()).toEqual([])
    expect(await plan('2027-01-08')).toEqual([b, null])
    expect(await now(staff)).toEqual(['now:A', 'next:A'])
  })

  it('example days that are over no longer hide the card', async () => {
    await t.admin(`update public.hq_duty_days set is_sample = (business_date = '2027-01-04')`)
    expect(await now(staff, '2027-01-05 14:00+09')).toEqual([])
    expect(await now(staff, '2027-01-06 14:00+09')).toEqual(['now:-', 'next:A'])
  })
})
