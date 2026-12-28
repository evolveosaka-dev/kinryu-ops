// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Demo account of 金龍本部 (migration 20261228000006).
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
})
