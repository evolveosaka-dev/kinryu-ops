// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// シフト担当 + 金龍社 visitor accounts (migration 20261206000001).
let t: TestDb
let manager: string
let leader: string // リーダー (can_lead_shift, phone)
let staff: string // スタッフ (plain staff)
let nophone: string // デンワナシ (can_lead_shift, no phone)
let visitor: string // 金龍社
let today = ''
let past = ''
let nowSlot = { business_date: '', shift: '' }

const TODAY = `(now() at time zone 'Asia/Tokyo')::date`
const leads = (user: string, from = past, to = today) =>
  t.as<{ business_date: string; shift: string; roster_name: string; phone: string | null; is_now: boolean }>(
    user,
    `select business_date::text, shift, roster_name, phone, is_now from public.shift_leads_between($1, $2)`,
    [from, to],
  )

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  manager = await t.createUser('boss@example.com')
  leader = await t.createUser('leader@example.com', { display_name: 'リーダー' })
  staff = await t.createUser('staff@example.com', { display_name: 'スタッフ' })
  nophone = await t.createUser('nophone@example.com', { display_name: 'デンワナシ' })
  visitor = await t.createUser('kinryu@example.com', { display_name: '金龍社' })
  await t.admin(`update public.profiles set roster_name = 'ボス' where id = $1`, [manager])
  for (const [id, name] of [
    [leader, 'リーダー'],
    [staff, 'スタッフ'],
    [nophone, 'デンワナシ'],
  ] as const)
    await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id, name])
  await t.admin(`update public.profiles set can_lead_shift = true where id in ($1, $2)`, [leader, nophone])
  await t.admin(`update public.profiles set lead_phone = '０９０ (1234) 5678' where id = $1`, [leader])
  const [row] = await t.admin<{ today: string; past: string }>(`select ${TODAY}::text as today, (${TODAY} - 3)::text as past`)
  today = row!.today
  past = row!.past
  nowSlot = (await t.admin<{ business_date: string; shift: string }>(`select business_date::text, shift from public.current_slot()`))[0]!
}, 60_000)

describe('visitor accounts (金龍社)', () => {
  it('approving a visitor gives status visitor, never active, and no staff rights', async () => {
    await t.as(manager, `update public.profiles set role = 'visitor', status = 'active', roster_name = 'スタッフ', can_patrol = true where id = $1`, [visitor])
    const [p] = await t.admin<{ status: string; roster_name: string | null; can_patrol: boolean }>(
      `select status, roster_name, can_patrol from public.profiles where id = $1`,
      [visitor],
    )
    expect(p).toEqual({ status: 'visitor', roster_name: null, can_patrol: false })
    await expect(t.admin(`update public.profiles set status = 'visitor' where id = $1`, [staff])).resolves.toBeDefined()
    // a staff member set to visitor status by mistake stays active
    expect((await t.admin<{ status: string }>(`select status from public.profiles where id = $1`, [staff]))[0]!.status).toBe('active')
  })

  it('a visitor passes none of the staff checks', async () => {
    const [r] = await t.as<{ a: boolean; m: boolean; v: boolean }>(visitor, `select public.is_active() a, public.is_manager() m, public.is_visitor() v`)
    expect(r).toEqual({ a: false, m: false, v: true })
    expect(await t.as(visitor, `select * from public.staff_directory()`)).toEqual([])
    expect(await t.as(visitor, `select id from public.profiles where id <> $1`, [visitor])).toEqual([])
    expect(await t.as(visitor, `select id from public.shift_assignments`)).toEqual([])
    expect(await t.as(visitor, `select id from public.chorei_records`)).toEqual([])
  })

  it('a visitor reads 全店舗シフト of every store', async () => {
    await t.admin(
      `insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
       values (date_trunc('month', $1::date)::date, $1, 'early', 'リーダー', '①', (select id from public.stores where code = 'midosuji'), 420, 1020, 'x')`,
      [today],
    )
    const month = `${today.slice(0, 7)}-01`
    expect(await t.as(visitor, `select roster_name from public.store_shift_month('①', $1)`, [month])).toEqual([{ roster_name: 'リーダー' }])
    expect(await t.as(visitor, `select public.shift_month_imported($1) as ok`, [month])).toEqual([{ ok: true }])
    expect(await t.as(null, `select public.shift_month_imported($1) as ok`, [month]).catch(() => 'denied')).toBe('denied')
  })
})

describe('シフト担当', () => {
  it('phone numbers are normalised and only the person or a manager edits them', async () => {
    expect((await t.admin<{ lead_phone: string }>(`select lead_phone from public.profiles where id = $1`, [leader]))[0]!.lead_phone).toBe('090-1234-5678')
    await expect(t.admin(`update public.profiles set lead_phone = 'abc' where id = $1`, [staff])).rejects.toThrow(/lead_phone/)
    await t.as(staff, `update public.profiles set lead_phone = '080 1111 2222' where id = $1`, [staff])
    await expect(t.as(staff, `update public.profiles set can_lead_shift = true where id = $1`, [staff])).rejects.toThrow(/only managers/)
  })

  it('only managers set a lead; the person must be allowed and have a phone', async () => {
    await expect(t.as(leader, `select public.set_shift_lead($1, 'early', 'リーダー')`, [today])).rejects.toThrow(/managers only/)
    await expect(t.as(manager, `select public.set_shift_lead($1, 'early', 'スタッフ')`, [today])).rejects.toThrow(/not_lead_candidate/)
    await expect(t.as(manager, `select public.set_shift_lead($1, 'early', 'デンワナシ')`, [today])).rejects.toThrow(/no_phone/)
    await t.as(manager, `select public.set_shift_lead($1, $2, 'リーダー')`, [nowSlot.business_date, nowSlot.shift])
    await t.as(manager, `select public.set_shift_lead($1, 'middle', 'リーダー')`, [past])
    // one per date × shift (covers both stores): setting again replaces
    await t.as(manager, `select public.set_shift_lead($1, 'middle', 'リーダー')`, [past])
    expect(await t.admin(`select id from public.shift_leads where business_date = $1`, [past])).toHaveLength(1)
    await expect(t.as(leader, `insert into public.shift_leads (business_date, shift, roster_name) values ($1, 'late', 'リーダー')`, [past])).rejects.toThrow()
  })

  it('the lead cannot remove their phone while on duty', async () => {
    await expect(t.as(leader, `update public.profiles set lead_phone = null where id = $1`, [leader])).rejects.toThrow(/lead_phone needed/)
  })

  it('who sees the phone: managers, the lead, 金龍社 only for the shift now / next', async () => {
    const from = past
    const to = nowSlot.business_date > today ? nowSlot.business_date : today
    const byVisitor = await leads(visitor, from, to)
    expect(byVisitor).toHaveLength(2)
    expect(byVisitor.find((l) => l.is_now)?.phone).toBe('090-1234-5678')
    expect(byVisitor.find((l) => !l.is_now)?.phone).toBeNull()
    expect((await leads(staff, from, to)).every((l) => l.phone === null)).toBe(true)
    expect((await leads(leader, from, to)).every((l) => l.phone === '090-1234-5678')).toBe(true)
    expect((await leads(manager, from, to)).every((l) => l.phone === '090-1234-5678')).toBe(true)
    expect(await leads(visitor, '2026-01-01', '2026-12-31')).toEqual([]) // > 62 days
  })

  it('clearing a lead', async () => {
    await t.as(manager, `select public.set_shift_lead($1, 'middle', null)`, [past])
    expect(await t.admin(`select id from public.shift_leads where business_date = $1`, [past])).toEqual([])
  })
})
