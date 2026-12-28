// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// 当番の責任者 / サブ責任者 (migration 20261228000004).
let t: TestDb
let manager: string
let sub: string
let staff: string
let hq: string
let store: string
let slot: { d: string; shift: string }
const NAMES: Record<string, string> = {}

type Info = { now?: { changes: Record<string, unknown>[]; incidents: Record<string, unknown>[] }; next?: { changes: Record<string, unknown>[] } } | null
const info = async (u: string) => (await t.as<{ i: Info }>(u, `select public.lead_shift_info() as i`))[0]!.i
const pushes = async () => {
  const r = await t.admin<{ user_id: string; kind: string; e: string | null }>(`select user_id, kind, data ->> 'event' as e from public.push_queue where kind in ('lead_incident', 'lead_change', 'hq_report') order by id`)
  await t.admin(`delete from public.push_queue`)
  return r.map((x) => `${NAMES[x.user_id]}:${x.kind}${x.e ? ':' + x.e : ''}`).sort()
}
const setLead = async (d: string, shift: string) => {
  await t.admin(`delete from public.lead_overrides`)
  await t.admin(`insert into public.lead_overrides (business_date, shift, lead_role, store_mark, person_name, profile_id) values ($1, $2, 'sub', '⑤', 'サブ', $3)`, [d, shift, sub])
}
const report = (u: string, kind: string, text: string) =>
  t.as(u, `select public.report_incident(p_store => $1, p_date => $2::date, p_shift => $3, p_occurred_at => now(), p_kind => $4, p_description => $5, p_action => '謝りました',
    p_original_texts => null, p_source_lang => null, p_customer_name => '鈴木', p_customer_phone => '090-1111-2222')`, [store, slot.d, slot.shift, kind, text])
const change = (d: string, shift: string, name = 'スタッフ') =>
  t.admin<{ id: string }>(
    `insert into public.shift_changes (kind, roster_name, business_date, shift, store_id, store_mark, start_min, end_min, late_min, reason, note, notice_min)
     values ('late', $4, $1, $2, $3, '①', 420, 1020, 30, 'sick', '熱がある', 10) returning id`, [d, shift, store, name])

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  manager = await t.createUser('boss@example.com', { display_name: 'ボス' })
  sub = await t.createUser('sub@example.com', { display_name: 'サブ' })
  staff = await t.createUser('staff@example.com', { display_name: 'スタッフ' })
  hq = await t.createUser('hq@example.com', { display_name: '山田' })
  Object.assign(NAMES, { [manager]: 'manager', [sub]: 'sub', [staff]: 'staff', [hq]: 'hq' })
  await t.admin(`update public.profiles set role = 'visitor', status = 'active' where id = $1`, [hq])
  for (const [id, n] of [[sub, 'サブ'], [staff, 'スタッフ']]) await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id, n])
  store = (await t.admin<{ id: string }>(`select id from public.stores where code = 'midosuji'`))[0]!.id
  slot = (await t.admin<{ d: string; shift: string }>(`select business_date::text as d, shift from public.current_slot()`))[0]!
  for (const u of [manager, sub, staff, hq]) await t.as(u, `select public.save_push_subscription('https://push.example/' || $1, 'k', 'a')`, [u])
}, 60_000)

beforeEach(async () => {
  await t.admin(`delete from public.shift_changes`)
  await setLead(slot.d, slot.shift)
  await t.admin(`delete from public.push_queue`)
})

describe('当番のサブ責任者', () => {
  it('B1: sees a short version of the incidents of the shift, without customer data', async () => {
    await report(staff, 'complaint', 'スープがぬるい。電話 090-1234-5678 に連絡。返金 1000000円')
    expect(await pushes()).toEqual(['sub:lead_incident'])
    const i = (await info(sub))!.now!.incidents
    expect(i).toHaveLength(1)
    expect(i[0]).toMatchObject({ kind: 'complaint', reporter: 'スタッフ', description: 'スープがぬるい。電話 （電話番号は非表示） に連絡。返金 1000000円' })
    expect(JSON.stringify(i)).not.toMatch(/鈴木|1111|1234/)
    // the record itself stays closed
    expect(await t.as(sub, `select id from public.incidents`)).toEqual([])
  })

  it('B2: sees and is told who is late, without the reason; cannot decide', async () => {
    const [c] = await change(slot.d, slot.shift)
    expect(await pushes()).toEqual(['sub:lead_change'])
    const x = (await info(sub))!.now!.changes
    expect(x).toMatchObject([{ name: 'スタッフ', kind: 'late', late_min: 30, status: 'open' }])
    expect(JSON.stringify(x)).not.toMatch(/sick|熱/)
    await expect(t.as(sub, `select public.decide_shift_change($1, true)`, [c!.id])).rejects.toThrow(/managers only/)
    expect(await t.as(sub, `select id from public.shift_changes`)).toEqual([])
  })

  it('is not told about their own report or about other days', async () => {
    await change(slot.d, slot.shift, 'サブ')
    const [d] = await t.admin<{ d: string }>(`select ($1::date + 2)::text as d`, [slot.d])
    await change(d!.d, slot.shift)
    expect(await pushes()).toEqual([])
  })

  it('off duty: nothing, and nobody else ever', async () => {
    await change(slot.d, slot.shift)
    expect(await info(staff)).toBeNull()
    expect(await info(hq)).toBeNull()
    await expect(info(null as unknown as string)).rejects.toThrow(/permission denied/)
    await t.admin(`delete from public.lead_overrides`)
    expect(await info(sub)).toBeNull()
  })

  it('internal functions cannot be called', async () => {
    await expect(t.as(sub, `select public.store_lead_ids()`)).rejects.toThrow(/permission denied/)
    await expect(t.as(staff, `select public.lead_changes($1::date, $2)`, [slot.d, slot.shift])).rejects.toThrow(/permission denied/)
  })

  it('B3: the next lead is told once about a report still open; answers reach them; managers hear about no confirmation', async () => {
    const [r] = await t.as<{ id: string }>(manager, `select public.send_hq_report($1, 'equipment', false, '製氷機') as id`, [store])
    await t.admin(`delete from public.push_queue`)
    await t.admin(`select public.remind_hq_reports()`)
    expect(await pushes()).toEqual([]) // sent in this shift
    await t.admin(`update public.hq_reports set created_at = public.shift_start($2::date, $3) - interval '1 hour' where id = $1`, [r!.id, slot.d, slot.shift])
    await t.admin(`select public.remind_hq_reports()`)
    const first = await t.admin<{ user_id: string; e: string }>(`select user_id, data ->> 'event' as e from public.push_queue`)
    expect(first.map((x) => `${NAMES[x.user_id]}:${x.e}`).sort()).toEqual(['manager:remind', 'sub:handover'])
    await t.admin(`select public.remind_hq_reports()`)
    expect(await t.admin(`select 1 from public.push_queue`)).toHaveLength(2)
    await pushes()
    await t.as(hq, `select public.reply_hq_report($1, '手配します')`, [r!.id])
    expect(await pushes()).toEqual(['manager:hq_report:reply', 'sub:hq_report:reply'])
  })

  it('test reports do not disturb the lead or managers', async () => {
    const [r] = await t.as<{ id: string }>(manager, `select public.send_hq_report($1, 'equipment', true, 'テスト', null, null, null, true) as id`, [store])
    await t.admin(`delete from public.push_queue`)
    await t.as(hq, `select public.act_hq_report($1, 'confirmed')`, [r!.id])
    expect(await pushes()).toEqual(['manager:hq_report:confirmed'])
  })
})
