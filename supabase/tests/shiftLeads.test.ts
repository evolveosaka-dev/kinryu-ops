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
  t.as<{ business_date: string; shift: string; roster_name: string; store_mark: string | null; is_now: boolean }>(
    user,
    `select business_date::text, shift, roster_name, store_mark, is_now from public.shift_leads_between($1, $2)`,
    [from, to],
  )

beforeAll(async () => {
  t = await createTestDb()
  // dates here may fall in next month: treat every month as already shown (the 25th rule: shiftPublish.test.ts)
  await t.admin(`create or replace function public.shift_visible_from(p_date date) returns date language sql immutable as $$ select date '2000-01-01' $$`)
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

  it('a visitor cannot read 全店舗シフト; staff can (2026-12-30)', async () => {
    await t.admin(
      `insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
       values (date_trunc('month', $1::date)::date, $1, 'early', 'リーダー', '①', (select id from public.stores where code = 'midosuji'), 420, 1020, 'x')`,
      [today],
    )
    const month = `${today.slice(0, 7)}-01`
    expect(await t.as(visitor, `select roster_name from public.store_shift_month('①', $1)`, [month])).toEqual([])
    expect(await t.as(visitor, `select public.shift_month_imported($1) as ok`, [month])).toEqual([{ ok: false }])
    expect(await t.as(staff, `select roster_name from public.store_shift_month('①', $1)`, [month])).toEqual([{ roster_name: 'リーダー' }])
    expect(await t.as(staff, `select public.shift_month_imported($1) as ok`, [month])).toEqual([{ ok: true }])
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

  it('only managers set a lead; the person must be allowed (no personal phone needed since 2026-12-22)', async () => {
    await expect(t.as(leader, `select public.set_shift_lead($1, 'early', 'リーダー')`, [today])).rejects.toThrow(/managers only/)
    await expect(t.as(manager, `select public.set_shift_lead($1, 'early', 'スタッフ')`, [today])).rejects.toThrow(/not_lead_candidate/)
    await t.as(manager, `select public.set_shift_lead($1, 'late', 'デンワナシ')`, [past])
    await t.as(manager, `select public.set_shift_lead($1, 'late', null)`, [past])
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

  it('staff see the lead and the store they work at (the app shows that store phone)', async () => {
    const from = past
    const to = nowSlot.business_date > today ? nowSlot.business_date : today
    const byStaff = await leads(staff, from, to)
    expect(byStaff).toHaveLength(2)
    expect(byStaff.every((l) => l.roster_name === 'リーダー')).toBe(true)
    expect(byStaff.find((l) => l.business_date === past)?.store_mark).toBeNull() // not working that shift
    // 金龍本部: only the shift running now, not the past one (2026-12-30)
    expect(await leads(visitor, from, to)).toEqual(byStaff.filter((l) => l.is_now))
    await t.as(manager, `select public.set_shift_lead($1, 'early', 'リーダー')`, [today])
    expect((await leads(staff, today, today)).find((l) => l.shift === 'early')?.store_mark).toBe('①')
    expect(await leads(staff, '2026-01-01', '2026-12-31')).toEqual([]) // > 62 days
  })

  it('clearing a lead', async () => {
    await t.as(manager, `select public.set_shift_lead($1, 'middle', null)`, [past])
    expect(await t.admin(`select id from public.shift_leads where business_date = $1`, [past])).toEqual([])
  })
})

describe('責任者 / サブ責任者 (2026-12-22)', () => {
  const rows = (user: string | null) =>
    t.as<{ roster_name: string; store_mark: string; lead_role: string; lead_rank: number | null; start_min: number }>(
      user,
      `select roster_name, store_mark, lead_role, lead_rank, start_min from public.store_leads_between($1, $1) order by start_min, roster_name`,
      [today],
    )

  it('a manager with a shift-table name becomes 責任者 by default', async () => {
    await t.admin(`insert into public.staff_roster (name) values ('ボス'), ('サブ'), ('ヒラ'), ('リーダー') on conflict (name) do nothing`)
    await t.admin(`update public.profiles set roster_name = null where id = $1`, [manager])
    await t.admin(`update public.profiles set roster_name = 'ボス' where id = $1`, [manager])
    const [r] = await t.admin<{ lead_role: string; lead_rank: number }>(`select lead_role, lead_rank from public.staff_roster where name = 'ボス'`)
    expect(r!.lead_role).toBe('chief')
    expect(r!.lead_rank).toBeGreaterThan(0)
    // unticked afterwards: stays unticked (the trigger runs only on role / name / status changes)
    await t.as(manager, `update public.staff_roster set lead_role = null, lead_rank = null where name = 'ボス'`)
    await t.as(manager, `update public.profiles set full_name = 'ボス 太郎' where id = $1`, [manager])
    expect((await t.admin<{ lead_role: string | null }>(`select lead_role from public.staff_roster where name = 'ボス'`))[0]!.lead_role).toBeNull()
  })

  it('only managers set the lists; staff and managers read who is on duty', async () => {
    await expect(t.as(staff, `update public.staff_roster set lead_role = 'chief' where name = 'スタッフ'`)).resolves.toBeDefined()
    expect((await t.admin<{ lead_role: string | null }>(`select lead_role from public.staff_roster where name = 'スタッフ'`))[0]?.lead_role ?? null).toBeNull()
    await expect(t.admin(`update public.staff_roster set lead_role = 'boss' where name = 'サブ'`)).rejects.toThrow()
    await t.as(manager, `update public.staff_roster set lead_role = 'sub', lead_rank = 2 where name = 'サブ'`)
    await t.as(manager, `update public.staff_roster set lead_role = 'chief', lead_rank = 1 where name = 'リーダー'`)
    for (const [name, start, end] of [
      ['サブ', 420, 660],
      ['ヒラ', 420, 1020],
    ] as const)
      await t.admin(
        `insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
         values (date_trunc('month', $1::date)::date, $1, 'early', $2, '⑤', (select id from public.stores where code = 'sennichimae'), $3, $4, 'x')`,
        [today, name, start, end],
      )
    const expected = [
      { roster_name: 'サブ', store_mark: '⑤', lead_role: 'sub', lead_rank: 2, start_min: 420 },
      { roster_name: 'リーダー', store_mark: '①', lead_role: 'chief', lead_rank: 1, start_min: 420 },
    ]
    expect(await rows(staff)).toEqual(expected) // ヒラ (no list) is not returned
    expect(await rows(manager)).toEqual(expected)
    expect(await rows(null).catch(() => 'denied')).toBe('denied')
  })

  it('a 責任者 / サブ責任者 with an account may be シフト担当', async () => {
    await t.admin(`update public.profiles set can_lead_shift = false where id = $1`, [leader])
    await t.as(manager, `select public.set_shift_lead($1, 'middle', 'リーダー')`, [today])
    await t.as(manager, `update public.staff_roster set lead_role = null where name = 'リーダー'`)
    await expect(t.as(manager, `select public.set_shift_lead($1, 'late', 'リーダー')`, [today])).rejects.toThrow(/not_lead_candidate/)
  })
})

describe('責任者 / サブ責任者 chosen by a manager (2026-12-22)', () => {
  const picks = (user: string) =>
    t.as<{ roster_name: string; store_mark: string; lead_role: string; manual: boolean; profile_id: string | null; start_min: number; end_min: number }>(
      user,
      `select roster_name, store_mark, lead_role, manual, profile_id, start_min, end_min from public.store_leads_between($1, $1) where manual`,
      [today],
    )

  it('only managers choose; a shift-table name or an active account', async () => {
    await expect(t.as(staff, `select public.set_lead_override($1, 'late', 'chief', '①', 'サブ')`, [today])).rejects.toThrow(/managers only/)
    await expect(t.as(manager, `select public.set_lead_override($1, 'late', 'chief', '①', 'ダレ')`, [today])).rejects.toThrow(/unknown_person/)
    await t.as(manager, `select public.set_lead_override($1, 'late', 'chief', '①', 'サブ')`, [today])
    await t.as(manager, `select public.set_lead_override($1, 'late', 'sub', '⑤', null, $2)`, [today, manager])
    const rows = await picks(staff)
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.lead_role === 'chief')).toMatchObject({ roster_name: 'サブ', store_mark: '①', start_min: 1380, end_min: 1860, profile_id: null })
    expect(rows.find((r) => r.lead_role === 'sub')).toMatchObject({ store_mark: '⑤', profile_id: manager })
    expect(await picks(manager)).toEqual(rows)
  })

  it('a chosen person not in the shift table is called on their own phone; someone working there is not', async () => {
    await t.admin(`update public.profiles set lead_phone = '090-0000-1234' where id = $1`, [manager])
    const phone = async () =>
      (await t.as<{ phone: string | null }>(staff, `select phone from public.store_leads_between($1, $1) where manual and lead_role = 'sub'`, [today]))[0]?.phone ?? null
    expect(await phone()).toBe('090-0000-1234')
    await t.admin(
      `insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
       values (date_trunc('month', $1::date)::date, $1, 'late', 'ボス', '⑤', (select id from public.stores where code = 'sennichimae'), 1380, 1860, 'x')`,
      [today],
    )
    await t.admin(`update public.profiles set roster_name = 'ボス' where id = $1`, [manager])
    expect(await phone()).toBeNull()
  })

  it('choosing again replaces, null clears; the table is not readable by staff', async () => {
    await t.as(manager, `select public.set_lead_override($1, 'late', 'chief', '⑤', 'リーダー')`, [today])
    expect((await picks(staff)).find((r) => r.lead_role === 'chief')).toMatchObject({ roster_name: 'リーダー', profile_id: leader })
    await t.as(manager, `select public.set_lead_override($1, 'late', 'chief', null, null)`, [today])
    expect((await picks(staff)).map((r) => r.lead_role)).toEqual(['sub'])
    expect(await t.as(staff, `select id from public.lead_overrides`)).toEqual([])
  })

  it('auto rows carry the account of the shift-table name', async () => {
    const [r] = await t.as<{ profile_id: string | null }>(manager, `select profile_id from public.store_leads_between($1, $1) where roster_name = 'リーダー' and not manual`, [today])
    expect(r?.profile_id ?? null).toBe(null) // リーダー is no longer on a list (previous test block unticked it)
    const accounts = await t.as<{ id: string }>(manager, `select id from public.lead_pick_accounts()`)
    expect(accounts.map((a) => a.id)).toContain(manager)
    expect(await t.as(staff, `select id from public.lead_pick_accounts()`)).toEqual([])
  })
})

describe('金龍本部 reads only the running and the next shift (2026-12-30)', () => {
  const at = (date: string, shift: string) =>
    t.admin(`create or replace function public.current_slot(p_at timestamptz default now()) returns table (business_date date, shift text)
             language sql stable set search_path = '' as $$ select date '${date}', '${shift}'::text $$`)
  const slots = async (user: string) =>
    (await t.as<{ s: string }>(user, `select distinct business_date::text || ' ' || shift as s from public.store_leads_between('2031-05-01', '2031-05-31') order by 1`)).map((r) => r.s)

  beforeAll(async () => {
    await t.admin(`update public.staff_roster set lead_role = 'chief', lead_rank = 1 where name = 'リーダー'`)
    await t.admin(
      `insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
       select '2031-05-01', d::date, x.shift, 'リーダー', '①', (select id from public.stores where code = 'midosuji'), x.a, x.b, 'x'
         from generate_series(date '2031-05-10', date '2031-05-13', interval '1 day') d, (values ('early', 420, 1020), ('middle', 1020, 1380), ('late', 1380, 1860)) x (shift, a, b)`,
    )
  })

  it.each([
    ['early', ['2031-05-11 early', '2031-05-11 middle']],
    ['middle', ['2031-05-11 late', '2031-05-11 middle']],
    ['late', ['2031-05-11 late', '2031-05-12 early']],
  ])('while %s runs', async (shift, expected) => {
    await at('2031-05-11', shift)
    expect(await slots(visitor)).toEqual(expected)
    expect(await slots(staff)).toHaveLength(12)
    expect(await slots(manager)).toHaveLength(12)
  })

  it('cannot call the helper or read the tables directly', async () => {
    await expect(t.as(visitor, `select public.is_now_or_next_slot('2031-05-11', 'late')`)).rejects.toThrow(/permission denied/)
    expect(await t.as(visitor, `select id from public.shift_assignments`)).toEqual([])
    expect(await t.as(visitor, `select name from public.staff_roster`)).toEqual([])
    expect(await t.as(visitor, `select * from public.store_shift_month('①', '2031-05-01')`)).toEqual([])
  })
})
