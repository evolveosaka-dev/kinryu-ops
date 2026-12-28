// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// 本部への連絡 (migration 20261228000002).
let t: TestDb
let manager: string
let lead: string
let staff: string
let hq: string
let hq2: string
let store: string
let first: string

const send = async (user: string, body = '製氷機が動きません', extra: { urgent?: boolean; test?: boolean } = {}) =>
  (await t.as<{ id: string }>(user, `select public.send_hq_report($1, 'equipment', $2, $3, null, null, null, $4) as id`, [store, extra.urgent ?? false, body, extra.test ?? false]))[0]!.id
const act = (user: string, id: string, a: string) => t.as(user, `select public.act_hq_report($1, $2)`, [id, a])
const reply = (user: string, id: string, body: string) => t.as(user, `select public.reply_hq_report($1, $2)`, [id, body])
const pushes = async () => {
  const r = await t.admin<{ user_id: string; e: string }>(`select user_id, data ->> 'event' as e from public.push_queue where kind = 'hq_report' order by id`)
  await t.admin(`delete from public.push_queue`)
  return r.map((x) => `${{ [manager]: 'manager', [lead]: 'lead', [staff]: 'staff', [hq]: 'hq', [hq2]: 'hq2' }[x.user_id]}:${x.e}`).sort()
}
const status = async (id: string) => (await t.admin<{ status: string }>(`select status from public.hq_reports where id = $1`, [id]))[0]!.status

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  manager = await t.createUser('boss@example.com', { display_name: 'ボス' })
  lead = await t.createUser('lead@example.com', { display_name: 'リーダー' })
  staff = await t.createUser('staff@example.com', { display_name: 'スタッフ' })
  hq = await t.createUser('hq@example.com', { display_name: '山田' })
  hq2 = await t.createUser('hq2@example.com', { display_name: '佐藤' })
  await t.admin(`update public.profiles set role = 'visitor', status = 'active' where id in ($1, $2)`, [hq, hq2])
  for (const [id, n] of [[lead, 'リーダー'], [staff, 'スタッフ']]) await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id, n])
  store = (await t.admin<{ id: string }>(`select id from public.stores where code = 'midosuji'`))[0]!.id
  // リーダー is the 責任者 of the shift running now
  await t.admin(`insert into public.lead_overrides (business_date, shift, lead_role, store_mark, person_name, profile_id) select business_date, shift, 'chief', '①', 'リーダー', $1 from public.current_slot()`, [lead])
  for (const u of [manager, lead, staff, hq, hq2]) await t.as(u, `select public.save_push_subscription('https://push.example/' || $1, 'k', 'a')`, [u])
}, 60_000)

describe('本部への連絡', () => {
  it('only managers send until the switch is on; plain staff never', async () => {
    await expect(send(lead)).rejects.toThrow(/not allowed/)
    await expect(t.as(lead, `select public.set_hq_reports_open(true)`)).rejects.toThrow(/managers only/)
    await expect(t.as(hq, `select public.set_hq_reports_open(true)`)).rejects.toThrow(/managers only/)
    await t.as(manager, `select public.set_hq_reports_open(true)`)
    first = await send(lead)
    await expect(send(staff)).rejects.toThrow(/not allowed/)
    await expect(send(hq)).rejects.toThrow(/not allowed/)
    expect(await pushes()).toEqual(['hq2:new', 'hq:new', 'manager:new'])
    expect((await t.as<{ a: unknown }>(lead, `select public.hq_report_access() as a`))[0]!.a).toEqual({ can_send: true, open: true, accounts: 2, receivers: 2 })
  })

  it('is seen by 金龍本部, managers and the lead, not by other staff or signed-out people; nobody writes the tables directly', async () => {
    for (const [u, n] of [[hq, 1], [hq2, 1], [manager, 1], [lead, 1], [staff, 0]] as const) expect(await t.as(u, `select id from public.hq_reports`)).toHaveLength(n)
    await expect(t.as(null, `select id from public.hq_reports`)).rejects.toThrow(/permission denied/)
    await expect(t.as(hq, `update public.hq_reports set body = 'x'`)).rejects.toThrow(/permission denied/)
    await expect(t.as(lead, `insert into public.hq_report_messages (report_id, author_name, side, body) values ($1, 'x', 'hq', 'x')`, [first])).rejects.toThrow(/permission denied/)
    await expect(reply(staff, first, 'x')).rejects.toThrow(/not allowed/)
    expect(await t.as(hq, `select id from public.incidents`)).toEqual([])
    expect(await t.as(hq, `select id from public.chat_messages`)).toEqual([])
  })

  it('確認しました only by 金龍本部, once, and tells the sender', async () => {
    await expect(act(manager, first, 'confirmed')).rejects.toThrow(/金龍本部 only/)
    await act(hq, first, 'confirmed')
    await act(hq2, first, 'confirmed')
    expect(await pushes()).toEqual(['lead:confirmed'])
    expect(await t.admin(`select status, confirmed_name from public.hq_reports where id = $1`, [first])).toEqual([{ status: 'confirmed', confirmed_name: '山田' }])
  })

  it('replies reach the other side; closing stops replies, reopening allows them', async () => {
    await reply(hq, first, '業者を手配します')
    expect(await pushes()).toEqual(['lead:reply'])
    await reply(manager, first, 'お願いします')
    expect(await pushes()).toEqual(['hq2:reply', 'hq:reply'])
    await act(hq, first, 'closed')
    // the manager wrote in it, so they are told too
    expect(await pushes()).toEqual(['lead:closed', 'manager:closed'])
    await expect(reply(lead, first, 'まだ直りません')).rejects.toThrow(/closed/)
    await act(lead, first, 'reopened')
    expect(await status(first)).toBe('confirmed')
    await reply(lead, first, 'まだ直りません')
    expect(await t.as(staff, `select id from public.hq_report_messages`)).toEqual([])
    expect(await t.as<{ x: string }>(hq2, `select side || ':' || coalesce(event, body) as x from public.hq_report_messages order by id`)).toEqual(
      ['hq:confirmed', 'hq:業者を手配します', 'store:お願いします', 'hq:closed', 'store:reopened', 'store:まだ直りません'].map((x) => ({ x })),
    )
    await pushes()
  })

  it('a first reply of 金龍本部 confirms the report', async () => {
    const id = await send(manager)
    await reply(hq, id, '確認します')
    expect(await status(id)).toBe('confirmed')
  })

  it('unconfirmed: the sender is reminded once, urgent sooner', async () => {
    const a = await send(lead, '急ぎ', { urgent: true })
    const b = await send(lead, '普通')
    await pushes()
    await t.admin(`update public.hq_reports set created_at = now() - interval '15 minutes' where id in ($1, $2)`, [a, b])
    await t.admin(`select public.remind_hq_reports()`)
    await t.admin(`select public.remind_hq_reports()`)
    // 管理者 hear about it too since 20261228000004
    expect(await pushes()).toEqual(['lead:remind', 'manager:remind'])
    await t.admin(`update public.hq_reports set created_at = now() - interval '31 minutes' where id = $1`, [b])
    await t.admin(`select public.remind_hq_reports()`)
    expect(await pushes()).toEqual(['lead:remind', 'manager:remind'])
  })

  it('after the shift a lead sees only what they sent', async () => {
    const other = await send(manager, '別件')
    await t.admin(`delete from public.lead_overrides`)
    const ids = (await t.as<{ id: string }>(lead, `select id from public.hq_reports`)).map((r) => r.id)
    expect(ids).toContain(first)
    expect(ids).not.toContain(other)
    await expect(send(lead)).rejects.toThrow(/not allowed/)
    await reply(lead, first, 'ありがとうございました')
  })

  it('test reports: managers only, other managers are not disturbed, only tests can be deleted', async () => {
    await pushes()
    const id = await send(manager, 'テストです', { test: true })
    expect(await pushes()).toEqual(['hq2:new', 'hq:new'])
    await expect(t.as(hq, `select public.delete_hq_test_report($1)`, [id])).rejects.toThrow(/managers only/)
    await expect(t.as(manager, `select public.delete_hq_test_report($1)`, [first])).rejects.toThrow(/not a test/)
    await t.as(manager, `select public.delete_hq_test_report($1)`, [id])
    expect(await t.admin(`select id from public.hq_reports where id = $1`, [id])).toEqual([])
  })

  it('金龍本部 accounts can test their notifications', async () => {
    await t.as(hq, `select public.send_test_push()`)
    expect(await t.admin(`select kind from public.push_queue where user_id = $1`, [hq])).toEqual([{ kind: 'test' }])
  })
})
