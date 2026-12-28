// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// 本部の連絡先 (migration 20261228000001).
let t: TestDb
let manager: string
let chief: string // 責任者 on duty
let sub: string // サブ責任者 of the other store
let extra: string // on the サブ list and working, but not the one on duty
let staff: string
let visitor: string
let yamada: string
let sato: string
let suzuki: string
let bandA: string
let bandB: string

interface Now { kind: string; name: string | null; phone: string | null; from_backup: boolean; can_call: boolean; until: string | null }
/** 2027-01-04 is a Monday */
const now = (user: string | null, at = '2027-01-04 14:00+09') =>
  t.as<Now>(user, `select kind, name, phone, from_backup, can_call, to_char(ends_at at time zone 'Asia/Tokyo', 'MM-DD HH24:MI') as until from public.hq_now($1)`, [at])
const contact = async (user: string, name: string, phone: string | null, backup = false) =>
  (await t.as<{ id: string }>(user, `select public.save_hq_contact(null, $1, '店舗運営', $2, true, $3, $4, true) as id`, [name, phone, phone !== null, backup]))[0]!.id

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  manager = await t.createUser('boss@example.com', { display_name: 'ボス' })
  const mk = async (name: string, role: string | null, rank: number | null) => {
    const id = await t.createUser(`${rank ?? 'x'}${role ?? 'n'}@example.com`, { display_name: name })
    await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id, name])
    await t.admin(`insert into public.staff_roster (name) values ($1) on conflict (name) do nothing`, [name])
    await t.admin(`update public.staff_roster set lead_role = $2, lead_rank = $3 where name = $1`, [name, role, rank])
    return id
  }
  chief = await mk('チーフ', 'chief', 1)
  sub = await mk('サブ', 'sub', 1)
  extra = await mk('ヒカエ', 'sub', 2)
  staff = await mk('スタッフ', null, null)
  visitor = await t.createUser('kinryu@example.com', { display_name: '本部さん' })
  await t.admin(`update public.profiles set role = 'visitor', status = 'active' where id = $1`, [visitor])
  for (const [name, mark, code] of [['チーフ', '①', 'midosuji'], ['サブ', '⑤', 'sennichimae'], ['ヒカエ', '⑤', 'sennichimae'], ['スタッフ', '①', 'midosuji']])
    await t.admin(
      `insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
       values ('2027-01-01', '2027-01-04', 'early', $1, $2, (select id from public.stores where code = $3), 420, 1020, 'x')`,
      [name, mark, code],
    )
}, 60_000)

describe('本部の連絡先', () => {
  it('shows nothing while nobody is registered', async () => {
    expect(await now(manager)).toEqual([])
  })

  it('managers and 金龍本部 edit; staff cannot edit or read the tables', async () => {
    yamada = await contact(manager, '山田', '090-0000-0001')
    sato = await contact(visitor, '佐藤', '090-0000-0002')
    suzuki = await contact(visitor, '鈴木', '090-0000-0003', true)
    await expect(contact(staff, 'x', null)).rejects.toThrow(/金龍本部 only/)
    await expect(contact(chief, 'x', null)).rejects.toThrow(/金龍本部 only/)
    for (const tb of ['hq_contacts', 'hq_duty_bands', 'hq_duty_days']) {
      expect(await t.as(chief, `select * from public.${tb}`)).toEqual([])
      await expect(t.as(null, `select * from public.${tb}`)).rejects.toThrow(/permission denied/)
      await expect(t.as(manager, `delete from public.${tb}`)).rejects.toThrow(/permission denied/)
    }
    expect(await t.as(visitor, `select id from public.hq_contacts`)).toHaveLength(3)
    expect(await t.admin(`select changed_by from public.hq_contacts where id = $1`, [sato])).toEqual([{ changed_by: '本部さん' }])
  })

  it('keeps no phone number without consent', async () => {
    await expect(t.as(manager, `select public.save_hq_contact(null, 'A', null, '090-1111-2222', false, false, false, true)`)).rejects.toThrow(/consent/)
  })

  it('saves the weekly plan, refuses overlapping bands and unknown people', async () => {
    const week = (id: string) => Array(7).fill(id)
    const save = (user: string, bands: unknown) => t.as(user, `select public.save_hq_week($1::jsonb)`, [JSON.stringify(bands)])
    await save(visitor, [
      { start_min: 540, end_min: 1080, days: week(yamada) },
      { start_min: 1080, end_min: 1380, days: week(sato) },
    ])
    const rows = await t.as<{ id: string }>(visitor, `select id from public.hq_duty_bands order by start_min`)
    ;[bandA, bandB] = rows.map((r) => r.id) as [string, string]
    await expect(save(manager, [{ start_min: 540, end_min: 1080, days: week(yamada) }, { start_min: 1000, end_min: 1380, days: week(sato) }])).rejects.toThrow(/overlap/)
    // 23:00–33:00 (= 9:00) runs into 8:00–12:00 of the next day
    await expect(save(manager, [{ start_min: 1380, end_min: 1980, days: week(yamada) }, { start_min: 480, end_min: 720, days: week(sato) }])).rejects.toThrow(/overlap/)
    await expect(save(manager, [{ start_min: 540, end_min: 1080, days: week('00000000-0000-0000-0000-000000000000') }])).rejects.toThrow(/unknown_person/)
    await expect(save(staff, [])).rejects.toThrow(/金龍本部 only/)
    expect(await t.as(chief, `select * from public.hq_schedule('2027-01-04', '2027-01-05')`)).toEqual([])
    expect(await t.as(visitor, `select * from public.hq_schedule('2027-01-04', '2027-01-05')`)).toHaveLength(4)
  })

  it('names for staff; numbers only for managers, 金龍本部 and the lead on duty', async () => {
    const names = (r: Now[]) => r.map((x) => [x.kind, x.name, x.phone])
    const full = [['now', '山田', '090-0000-0001'], ['next', '佐藤', '090-0000-0002'], ['backup', '鈴木', '090-0000-0003']]
    const bare = full.map(([k, n]) => [k, n, null])
    for (const u of [manager, visitor, chief, sub]) expect(names(await now(u))).toEqual(full)
    for (const u of [extra, staff]) {
      const r = await now(u)
      expect(names(r)).toEqual(bare)
      expect(r.every((x) => !x.can_call)).toBe(true)
    }
    // after the shift the lead no longer sees the numbers
    expect((await now(chief, '2027-01-04 17:30+09')).every((x) => x.phone === null)).toBe(true)
    await expect(now(null)).rejects.toThrow(/permission denied/)
  })

  it('a lead chosen by a manager counts', async () => {
    await t.as(manager, `select public.set_lead_override('2027-01-04', 'early', 'sub', '⑤', 'ヒカエ')`)
    expect((await now(extra))[0]!.can_call).toBe(true)
    expect((await now(sub))[0]!.can_call).toBe(false)
    await t.as(manager, `select public.set_lead_override('2027-01-04', 'early', 'sub', null, null)`)
  })

  it('at night the backup answers until the next band', async () => {
    const r = await now(manager, '2027-01-05 02:00+09')
    expect(r[0]).toMatchObject({ kind: 'now', name: '鈴木', from_backup: true, until: '01-05 09:00' })
    expect(r[1]).toMatchObject({ kind: 'next', name: '山田' })
    expect(r).toHaveLength(2)
  })

  it('one changed day: same person all day is merged, nobody → backup, reset → weekly plan', async () => {
    const set = (cells: unknown, note: string | null = null) => t.as(visitor, `select public.set_hq_day('2027-01-04', $1::jsonb, $2)`, [cells && JSON.stringify(cells), note])
    await set({ [bandA]: sato, [bandB]: sato }, '山田さん休み')
    expect((await now(manager))[0]).toMatchObject({ name: '佐藤', until: '01-04 23:00' })
    expect((await now(manager))[1]).toMatchObject({ kind: 'next', name: '山田' })
    await set({ [bandA]: null, [bandB]: sato })
    expect((await now(manager))[0]).toMatchObject({ name: '鈴木', from_backup: true, until: '01-04 18:00' })
    await set(null)
    expect((await now(manager))[0]).toMatchObject({ name: '山田', from_backup: false })
    expect(await t.admin(`select action from public.audit_log where table_name = 'hq_duty_days' order by id desc limit 1`)).toEqual([{ action: 'delete' }])
  })

  it('someone who left is replaced by the backup, and nobody at all is shown as nobody', async () => {
    const active = (id: string, on: boolean) => t.admin(`update public.hq_contacts set active = $2 where id = $1`, [id, on])
    await active(yamada, false)
    expect((await now(manager))[0]).toMatchObject({ name: '鈴木', from_backup: true })
    await active(suzuki, false)
    expect((await now(manager))[0]).toMatchObject({ kind: 'now', name: null })
    await active(yamada, true)
    await active(suzuki, true)
  })

  it('logs calls with the answer; staff cannot log', async () => {
    const [l] = await t.as<{ id: string }>(manager, `select public.log_hq_call($1, 'phone') as id`, [yamada])
    await expect(t.as(staff, `select public.log_hq_call($1, 'phone')`, [yamada])).rejects.toThrow(/not allowed/)
    await expect(t.as(visitor, `select public.log_hq_call($1, 'phone')`, [yamada])).rejects.toThrow(/not allowed/)
    await expect(t.as(manager, `select public.set_hq_call_result($1, 'sent')`, [l!.id])).rejects.toThrow(/not found/)
    await expect(t.as(staff, `select public.set_hq_call_result($1, 'reached')`, [l!.id])).rejects.toThrow(/not found/)
    await t.as(manager, `select public.set_hq_call_result($1, 'no_answer')`, [l!.id])
    expect(await t.as(visitor, `select contact_name, user_name, result from public.hq_call_log`)).toEqual([{ contact_name: '山田', user_name: 'ボス', result: 'no_answer' }])
    expect(await t.as(staff, `select id from public.hq_call_log`)).toEqual([])
  })
})
