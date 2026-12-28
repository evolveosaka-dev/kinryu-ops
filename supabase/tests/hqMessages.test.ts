// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Messages from 金龍本部 to the 責任者 of a shift or to all 管理者 (migration 20261228000008).
let t: TestDb
const id: Record<string, string> = {}
let slot: { d: string; shift: string }
let next: { d: string; shift: string }

const send = async (u: string, to: string, s?: { d: string; shift: string }, body = '確認をお願いします') =>
  (await t.as<{ id: string }>(id[u]!, `select public.send_hq_message($1, $2, $3, $4) as id`, [to, body, s?.d ?? null, s?.shift ?? null]))[0]!.id
const act = (u: string, r: string, a: string) => t.as(id[u]!, `select public.act_hq_report($1, $2)`, [r, a])
const reply = (u: string, r: string, b = '了解です') => t.as(id[u]!, `select public.reply_hq_report($1, $2)`, [r, b])
const sees = async (r: string) => {
  const out: string[] = []
  for (const [n, u] of Object.entries(id)) if ((await t.as(u, `select id from public.hq_reports where id = $1`, [r])).length) out.push(n)
  return out.sort()
}
const pushes = async () => {
  const rows = await t.admin<{ user_id: string; e: string; msg: boolean }>(`select user_id, data ->> 'event' as e, (data ->> 'msg')::boolean as msg from public.push_queue where kind = 'hq_report'`)
  await t.admin(`delete from public.push_queue`)
  expect(rows.every((r) => r.msg)).toBe(true)
  return rows.map((r) => `${Object.entries(id).find(([, u]) => u === r.user_id)![0]}:${r.e}`).sort()
}
const lead = (role: string, name: string, s = slot) =>
  t.admin(`insert into public.lead_overrides (business_date, shift, lead_role, store_mark, person_name, profile_id) values ($1, $2, $3, $4, $5, (select id from public.profiles where roster_name = $5))`, [s.d, s.shift, role, role === 'chief' ? '①' : '⑤', name])

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('admin@example.com', 'admin'), ('boss@example.com', 'manager')`)
  for (const n of ['admin', 'boss', 'chief', 'sub', 'late', 'staff', 'hq', 'hq2', 'demo']) id[n] = await t.createUser(`${n}@example.com`, { display_name: n })
  await t.admin(`update public.profiles set role = 'visitor', status = 'visitor', is_test_account = (id = $3) where id in ($1, $2, $3)`, [id.hq, id.hq2, id.demo])
  for (const n of ['chief', 'sub', 'late', 'staff']) await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id[n], n])
  for (const u of Object.values(id)) await t.as(u, `select public.save_push_subscription('https://push.example/' || $1, 'k', 'a')`, [u])
  slot = (await t.admin<{ d: string; shift: string }>(`select business_date::text as d, shift from public.current_slot()`))[0]!
  const x = (await t.as<{ x: { next: { date: string; shift: string } } }>(id.hq!, `select public.hq_message_targets() as x`))[0]!.x.next
  next = { d: x.date, shift: x.shift }
}, 60_000)

beforeEach(async () => {
  await t.admin(`delete from public.lead_overrides`)
  await t.admin(`delete from public.push_queue`)
  await lead('chief', 'chief')
  await lead('sub', 'sub')
  await lead('chief', 'late', next)
})

describe('messages from 金龍本部', () => {
  it('shows whom one can write to, to 金龍本部 only', async () => {
    const x = (await t.as<{ x: unknown }>(id.hq!, `select public.hq_message_targets() as x`))[0]!.x
    expect(x).toMatchObject({ test: false, managers: 2, managers_push: 2, now: { date: slot.d, shift: slot.shift, name: 'chief', account: true, push: true }, next: { name: 'late' } })
    for (const u of ['boss', 'chief', 'staff']) expect((await t.as<{ x: unknown }>(id[u]!, `select public.hq_message_targets() as x`))[0]!.x).toBeNull()
  })

  it('to the 責任者: only they are notified; all 管理者 and 金龍本部 read it, サブ and staff do not', async () => {
    const r = await send('hq', 'lead', slot)
    expect(await pushes()).toEqual(['chief:new'])
    expect(await sees(r)).toEqual(['admin', 'boss', 'chief', 'demo', 'hq', 'hq2'])
    for (const u of ['sub', 'staff', 'late']) await expect(reply(u, r)).rejects.toThrow(/not allowed/)
    await expect(act('hq', r, 'confirmed')).rejects.toThrow(/only/)
    await reply('chief', r)
    expect(await pushes()).toEqual(['hq2:reply', 'hq:reply'])
    expect(await t.as(id.hq2!, `select author_name, side, event, body from public.hq_report_messages where report_id = $1 order by id`, [r])).toEqual([
      { author_name: 'chief', side: 'store', event: 'confirmed', body: null },
      { author_name: 'chief', side: 'store', event: null, body: '了解です' },
    ])
    // a 管理者 joins; the answer of 金龍本部 reaches both
    await reply('boss', r)
    await pushes()
    await reply('hq2', r, 'ありがとう')
    expect(await pushes()).toEqual(['boss:reply', 'chief:reply'])
    await act('hq', r, 'closed')
    await expect(reply('chief', r)).rejects.toThrow(/closed/)
  })

  it('the next shift: goes to that 責任者, not to the one on duty', async () => {
    const r = await send('hq', 'lead', next)
    expect(await pushes()).toEqual(['late:new'])
    expect(await sees(r)).toEqual(['admin', 'boss', 'demo', 'hq', 'hq2', 'late'])
  })

  it('a hand-over inside the shift: the new 責任者 reads and answers too', async () => {
    const r = await send('hq', 'lead', slot)
    await t.admin(`delete from public.lead_overrides`)
    await lead('chief', 'late')
    expect(await sees(r)).toContain('late')
    await reply('late', r)
    await pushes()
    await reply('hq', r)
    expect(await pushes()).toEqual(['chief:reply', 'late:reply'])
  })

  it('to all 管理者: every 管理者 is notified, the 責任者 does not see it', async () => {
    const r = await send('hq', 'manager')
    expect(await pushes()).toEqual(['admin:new', 'boss:new'])
    expect(await sees(r)).toEqual(['admin', 'boss', 'demo', 'hq', 'hq2'])
    await act('boss', r, 'confirmed')
    expect(await pushes()).toEqual(['hq2:confirmed', 'hq:confirmed'])
  })

  it('a 責任者 without account or notifications: 管理者 are notified', async () => {
    await t.admin(`delete from public.lead_overrides`)
    await lead('chief', '外の人')
    await send('hq', 'lead', slot)
    expect(await pushes()).toEqual(['admin:new', 'boss:new'])
  })

  it('refuses other senders, other shifts, nobody on duty and empty text', async () => {
    for (const u of ['boss', 'chief', 'staff']) await expect(send(u, 'manager')).rejects.toThrow(/not allowed/)
    await expect(send('hq', 'lead', { d: '2026-01-01', shift: 'early' })).rejects.toThrow(/shift_changed/)
    await expect(send('hq', 'manager', undefined, '  ')).rejects.toThrow()
    await expect(send('hq', 'x')).rejects.toThrow(/bad receiver/)
    await t.admin(`delete from public.lead_overrides`)
    await expect(send('hq', 'lead', slot)).rejects.toThrow(/no_lead/)
    await expect(t.as(id.staff!, `select public.store_chief_at()`)).rejects.toThrow(/permission denied/)
  })

  it('the demo account: marked test, no 責任者 sees it, only システム管理者 are notified, nobody else hears the answers', async () => {
    const r = await send('demo', 'lead', slot)
    expect(await pushes()).toEqual(['admin:new'])
    expect(await sees(r)).toEqual(['admin', 'boss', 'demo', 'hq', 'hq2'])
    await reply('admin', r)
    expect(await pushes()).toEqual([]) // test accounts get no notifications (queue_push); the app refreshes by itself
    await reply('demo', r)
    expect(await pushes()).toEqual(['admin:reply'])
    await t.as(id.boss!, `select public.delete_hq_test_report($1)`, [r])
    const real = await send('hq', 'manager')
    await expect(reply('demo', real)).rejects.toThrow(/not allowed/)
  })

  it('is left out of the reminders for reports to 金龍本部', async () => {
    const r = await send('hq', 'manager')
    await t.admin(`update public.hq_reports set created_at = now() - interval '1 day' where id = $1`, [r])
    await pushes()
    await t.admin(`select public.remind_hq_reports()`)
    expect(await t.admin(`select 1 from public.push_queue`)).toHaveLength(0)
  })
})
