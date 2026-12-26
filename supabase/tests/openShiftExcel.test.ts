// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Migration 20261226000002: approved 応募 → cell of the workbook (queue only; the file itself is tested in shiftCells.test.ts).
let t: TestDb
let boss: string
const who: Record<string, string> = {}
const month = '2031-01-01'
interface Edit { id: string; action: string; business_date: string; shift: string; roster_name: string; value: string }
interface Job { month: string; edits: Edit[] }
const row = (name: string, date: string) => ({ business_date: date, shift: 'middle', roster_name: name, store_mark: '⑤', start_min: 1020, end_min: 1380, raw: '⑤17-23' })
const imp = (rows: unknown[]) => t.admin(`select public.apply_shift_import($1, $2::jsonb, 'office365', null)`, [month, JSON.stringify(rows)])
const before = async (file: string, rows: unknown[]) => (await t.admin<{ d: { roster_name: string }[] }>(`select public.open_cells_before_import($1, $2, $3::jsonb) d`, [month, file, JSON.stringify(rows)]))[0]!.d
const claim = async () => (await t.admin<{ j: Job | null }>(`select public.claim_open_cells() j`))[0]!.j
const finish = (j: Job, states: Record<string, string>, error: string | null = null) =>
  t.admin(`select public.finish_open_cells($1::jsonb, $2::jsonb, 'A.xlsm', $3)`, [JSON.stringify(j.edits), JSON.stringify(states), error])
const app = async (name: string) => (await t.admin<{ id: string; status: string; want: string | null; state: string | null }>(`select id, status, excel_want want, excel_state state from public.open_shift_applications where roster_name = $1`, [name]))[0]!
const names = async (date: string) => (await t.admin<{ n: string }>(`select roster_name n from public.shift_assignments where business_date = $1 order by 1`, [date])).map((r) => r.n)
const slotId = async (date: string) => (await t.admin<{ id: string }>(`select id from public.open_shifts where business_date = $1`, [date]))[0]!.id
const apply = async (name: string, date: string) => (await t.as<{ x: string }>(who[name]!, `select public.apply_open_shift($1) x`, [await slotId(date)]))[0]!.x
const decide = (id: string, ok = true) => t.as(boss, `select public.decide_open_shift($1, $2)`, [id, ok])
const cancel = (id: string) => t.as(boss, `select public.cancel_open_shift($1)`, [id])
const later = () => t.admin(`update public.open_shift_applications set excel_at = now() - interval '1 hour', excel_next_at = null`)

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  boss = await t.createUser('boss@example.com')
  for (const [i, name] of ['ミナミ', 'ヒガシ', 'ニシ'].entries()) {
    who[name] = await t.createUser(`s${i}@example.com`, { display_name: name })
    await t.admin(`insert into public.staff_roster (name) values ($1)`, [name])
    await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [who[name], name])
    await t.admin(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, 'k', 'a')`, [who[name], `https://push.example/${i}`])
  }
  await t.admin(`create or replace function public.tokyo_today() returns date language sql stable set search_path = '' as $$ select date '2030-12-26' $$`)
  await imp([row('キタ', '2031-01-05')])
  await t.admin(`select public.apply_open_shifts($1, $2::jsonb)`, [month, JSON.stringify([{ ...row('', '2031-01-05'), needed: 1 }, { ...row('', '2031-01-07'), shift: 'late', store_mark: '①', start_min: 1320, end_min: 1740, needed: 1 }])])
}, 60_000)

describe('応募 → Excel', () => {
  it('the last place given: chosen and not chosen are both told, and see it in the app', async () => {
    const a = await apply('ミナミ', '2031-01-05')
    await apply('ヒガシ', '2031-01-05')
    await decide(a)
    expect((await app('ヒガシ')).status).toBe('declined')
    const told = await t.admin<{ user_id: string; ok: string }>(`select user_id, data ->> 'ok' ok from public.push_queue where kind = 'open_decided' order by id`)
    expect(told).toEqual([{ user_id: who['ミナミ'], ok: 'true' }, { user_id: who['ヒガシ'], ok: 'false' }])
    const seen = await t.as<{ my_status: string; my_decided_at: string | null }>(who['ヒガシ']!, `select my_status, my_decided_at from public.open_shift_list() where my_status is not null`)
    expect(seen).toMatchObject([{ my_status: 'declined' }])
    expect(seen[0]!.my_decided_at).not.toBeNull()
  })

  it('staff cannot call the queue', async () => {
    await expect(t.as(boss, `select public.claim_open_cells()`)).rejects.toThrow(/permission denied/)
    await expect(t.as(boss, `select public.finish_open_cells('[]', '{}', null, null)`)).rejects.toThrow(/permission denied/)
    await expect(t.as(boss, `select public.open_cells_before_import('${month}', 'x', '[]')`)).rejects.toThrow(/permission denied/)
  })

  it('one run at a time; a file in use is tried again later', async () => {
    const j = (await claim())!
    expect(j).toMatchObject({ month, edits: [{ action: 'add', business_date: '2031-01-05', shift: 'middle', roster_name: 'ミナミ', value: '⑤17-23' }] })
    expect(await claim()).toBeNull()
    await finish(j, {}, 'busy')
    expect((await app('ミナミ')).state).toBe('waiting')
    expect(await claim()).toBeNull() // not before 3 minutes
    await later()
    const again = (await claim())!
    await finish(again, { [again.edits[0]!.id]: 'done' })
    expect(await app('ミナミ')).toMatchObject({ status: 'approved', state: 'done' })
    expect(await claim()).toBeNull()
  })

  it('cancelled while the cell is being written: the removal is not lost, and no second run starts', async () => {
    const a = await apply('ニシ', '2031-01-07')
    await decide(a)
    const j = (await claim())!
    expect(j.edits[0]!.value).toBe('①22-5')
    await cancel(a)
    expect(await claim()).toBeNull()
    await finish(j, { [a]: 'done' })
    expect(await app('ニシ')).toMatchObject({ status: 'cancelled', want: 'remove', state: 'waiting' })
    // still in the workbook for a moment: left out of the import
    expect(await before('A.xlsm', [row('ミナミ', '2031-01-05')])).toMatchObject([{ roster_name: 'ニシ' }])
    const r = (await claim())!
    expect(r.edits[0]!.action).toBe('remove')
    await finish(r, { [a]: 'done' })
    expect(await before('A.xlsm', [row('ミナミ', '2031-01-05')])).toEqual([])
  })

  it('another workbook from now on (テスト用 → the real one): written there again', async () => {
    await later()
    await before('B.xlsm', [])
    expect(await app('ミナミ')).toMatchObject({ status: 'approved', state: 'waiting' })
    const j = (await claim())!
    await finish(j, { [j.edits[0]!.id]: 'done' })
  })

  it('emptied by hand in the workbook: cancelled, the person is told and the shift goes', async () => {
    await before('A.xlsm', []) // written a moment ago: the download may be older
    expect((await app('ミナミ')).status).toBe('approved')
    await later()
    await before('A.xlsm', [])
    await imp([row('キタ', '2031-01-05')])
    expect((await app('ミナミ')).status).toBe('cancelled')
    expect(await names('2031-01-05')).toEqual(['キタ'])
    expect((await t.admin<{ c: string }>(`select data ->> 'cancelled' c from public.push_queue where kind = 'open_decided' and user_id = $1 order by id desc limit 1`, [who['ミナミ']]))[0]!.c).toBe('true')
  })

  it('typed by hand after a conflict = done; cancelling after an import takes the shift out', async () => {
    const a = await apply('ミナミ', '2031-01-05')
    await decide(a)
    const j = (await claim())!
    await finish(j, { [a]: 'conflict' })
    expect((await app('ミナミ')).state).toBe('conflict')
    const rows = [row('キタ', '2031-01-05'), row('ミナミ', '2031-01-05')]
    await before('A.xlsm', rows)
    await imp(rows)
    expect((await app('ミナミ')).state).toBe('done')
    await cancel(a)
    expect(await names('2031-01-05')).toEqual(['キタ'])
    expect(await app('ミナミ')).toMatchObject({ status: 'cancelled', want: 'remove', state: 'waiting' })
  })
})
