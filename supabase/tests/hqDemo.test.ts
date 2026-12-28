// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Demo account of 金龍本部 (migrations 20261228000006 / 7).
let t: TestDb
let manager: string
let staff: string
let demo: string
let store: string
const send = async (test: boolean) =>
  (await t.as<{ id: string }>(manager, `select public.send_hq_report($1, 'equipment', false, '製氷機', null, null, null, $2) as id`, [store, test]))[0]!.id
const status = async (id: string) => (await t.admin<{ status: string }>(`select status from public.hq_reports where id = $1`, [id]))[0]!.status

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  manager = await t.createUser('boss@example.com', { display_name: 'ボス' })
  staff = await t.createUser('staff@example.com')
  demo = await t.createUser('demo@example.com', { display_name: 'デモ' })
  await t.admin(`update public.profiles set status = 'active' where id = $1`, [staff])
  await t.admin(`update public.profiles set role = 'visitor', status = 'visitor', is_test_account = true where id = $1`, [demo])
  for (const u of [manager, staff, demo]) await t.as(u, `select public.save_push_subscription('https://push.example/' || $1, 'k', 'a')`, [u])
  store = (await t.admin<{ id: string }>(`select id from public.stores where code = 'midosuji'`))[0]!.id
}, 60_000)

describe('金龍本部 demo account', () => {
  it('confirms, answers and closes a test report; only the sender hears of it', async () => {
    const id = await send(true)
    await t.admin(`delete from public.push_queue`)
    await t.as(demo, `select public.act_hq_report($1, 'confirmed')`, [id])
    expect(await status(id)).toBe('confirmed')
    await t.as(demo, `select public.reply_hq_report($1, '業者を手配します')`, [id])
    await t.as(demo, `select public.act_hq_report($1, 'closed')`, [id])
    expect(await status(id)).toBe('closed')
    expect(await t.admin(`select distinct user_id from public.push_queue`)).toEqual([{ user_id: manager }])
  })

  it('reads a real report but cannot touch it, nor delete or send anything', async () => {
    const id = await send(false)
    expect(await t.as(demo, `select id from public.hq_reports where id = $1`, [id])).toHaveLength(1)
    for (const q of [`act_hq_report($1, 'confirmed')`, `act_hq_report($1, 'closed')`, `reply_hq_report($1, 'x')`, `delete_hq_test_report($1)`])
      await expect(t.as(demo, `select public.${q}`, [id])).rejects.toThrow(/not allowed|managers only/)
    await expect(t.as(demo, `select public.send_hq_report($1, 'equipment', false, 'x', null, null, null, true)`, [store])).rejects.toThrow(/not allowed/)
    expect(await status(id)).toBe('open')
  })

  it('keeps its own 担当, numbers and plan, apart from the real ones in both directions', async () => {
    const person = async (u: string, name: string, phone: string) =>
      (await t.as<{ id: string }>(u, `select public.save_hq_contact(null, $1, null, $2, true, true, true, true) as id`, [name, phone]))[0]!.id
    const week = (u: string, id: string) => t.as(u, `select public.save_hq_week($1)`, [JSON.stringify([{ start_min: 540, end_min: 1080, days: Array(7).fill(id) }])])
    const names = async (u: string) => (await t.as<{ name: string }>(u, `select name from public.hq_contacts`)).map((r) => r.name)
    const now = async (u: string) => (await t.as<{ n: string }>(u, `select kind || ':' || name || ':' || coalesce(phone, '-') as n from public.hq_now('2027-01-04 14:00+09') where kind = 'now'`)).map((r) => r.n)
    const demoId = await person(demo, 'デモ担当', '090-0000-0001')
    await week(demo, demoId)
    // only the demo exists: the stores still see nobody
    expect(await now(demo)).toEqual(['now:デモ担当:090-0000-0001'])
    expect(await now(manager)).toEqual([])
    expect(await now(staff)).toEqual([])
    expect(await names(manager)).toEqual([])

    const realId = await person(manager, '本物', '090-0000-0002')
    await week(manager, realId)
    expect(await names(demo)).toEqual(['デモ担当'])
    expect(await names(manager)).toEqual(['本物'])
    expect(await now(manager)).toEqual(['now:本物:090-0000-0002'])
    expect(await now(staff)).toEqual(['now:本物:-'])
    // saving one plan leaves the other
    await week(demo, demoId)
    expect(await t.as(manager, `select id from public.hq_duty_bands`)).toHaveLength(1)
    expect(await t.admin(`select id from public.hq_duty_bands`)).toHaveLength(2)

    // the same date can be changed on both sides
    const day = async (u: string, cells: string | null) => t.as(u, `select public.set_hq_day('2027-01-04', $1)`, [cells])
    const band = async (u: string) => (await t.as<{ id: string }>(u, `select id from public.hq_duty_bands`))[0]!.id
    await day(demo, JSON.stringify({ [await band(demo)]: null }))
    await day(manager, JSON.stringify({ [await band(manager)]: realId }))
    expect(await t.as(demo, `select contact_id from public.hq_schedule('2027-01-04', '2027-01-04')`)).toEqual([{ contact_id: null }])
    expect(await t.as(manager, `select contact_id from public.hq_schedule('2027-01-04', '2027-01-04')`)).toEqual([{ contact_id: realId }])
    await day(demo, null)
    expect(await t.admin(`select is_test from public.hq_duty_days`)).toEqual([{ is_test: false }])

    // no touching or using the people of the other side
    await expect(t.as(demo, `select public.save_hq_contact($1, 'x', null, null, false, false, false, true)`, [realId])).rejects.toThrow(/contact not found/)
    await expect(t.as(manager, `select public.save_hq_contact($1, 'x', null, null, false, false, false, true)`, [demoId])).rejects.toThrow(/contact not found/)
    await expect(week(demo, realId)).rejects.toThrow(/unknown_person/)
    await expect(week(manager, demoId)).rejects.toThrow(/unknown_person/)

    // who called the real people is not shown to the demo
    await t.as(manager, `select public.log_hq_call($1, 'phone')`, [realId])
    expect(await t.as(demo, `select id from public.hq_call_log`)).toHaveLength(0)
    expect(await t.as(manager, `select id from public.hq_call_log`)).toHaveLength(1)
  })
})
