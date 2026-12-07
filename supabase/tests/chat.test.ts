// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// 連絡 (migration 20261207000001): 1-to-1 private even from managers, groups, push, edit / recall in 1 minute.
let t: TestDb
let boss: string // manager
let aki: string // staff, works today 早番 at 千日前
let ben: string // staff, home 御堂筋, no shift
let tester: string // test account
let visitor: string // 金龍社
let today = ''
let slot = { business_date: '', shift: '' }

type Inbox = { id: string; kind: string; other_name: string | null; unread: number; last_body: string | null }
const inbox = (u: string) => t.as<Inbox>(u, `select id, kind, other_name, unread, last_body from public.chat_inbox()`)
const send = async (u: string, thread: string, body: string) =>
  (await t.as<{ id: string }>(u, `select public.chat_send($1, $2) as id`, [thread, body]))[0]!.id
const msgs = (u: string, thread: string) =>
  t.as<{ body: string; read_count: number | null; recalled_at: string | null }>(u, `select body, read_count, recalled_at from public.chat_thread_messages($1)`, [thread])

beforeAll(async () => {
  t = await createTestDb()
  await t.admin(`insert into public.bootstrap_accounts (email, role) values ('boss@example.com', 'manager')`)
  boss = await t.createUser('boss@example.com', { display_name: 'ボス' })
  aki = await t.createUser('aki@example.com', { display_name: 'アキ' })
  ben = await t.createUser('ben@example.com', { display_name: 'ベン' })
  tester = await t.createUser('tester@example.com', { display_name: 'テスト' })
  visitor = await t.createUser('kinryu@example.com', { display_name: '金龍社' })
  await t.admin(`update public.profiles set roster_name = 'ボス' where id = $1`, [boss])
  for (const [id, name] of [[aki, 'アキ'], [ben, 'ベン'], [tester, 'テスト']] as const)
    await t.admin(`update public.profiles set status = 'active', roster_name = $2 where id = $1`, [id, name])
  await t.admin(`update public.profiles set home_store_id = (select id from public.stores where code = 'midosuji') where id = $1`, [ben])
  await t.admin(`update public.profiles set is_test_account = true where id = $1`, [tester])
  await t.admin(`update public.profiles set role = 'visitor', status = 'active' where id = $1`, [visitor])
  slot = (await t.admin<{ business_date: string; shift: string }>(`select business_date::text, shift from public.current_slot()`))[0]!
  today = (await t.admin<{ d: string }>(`select (now() at time zone 'Asia/Tokyo')::date::text d`))[0]!.d
  await t.admin(
    `insert into public.shift_assignments (month, business_date, shift, roster_name, store_mark, store_id, start_min, end_min, raw)
     values (date_trunc('month', $1::date)::date, $1, $2, 'アキ', '⑤', (select id from public.stores where code = 'sennichimae'), 420, 1020, 'x')`,
    [slot.business_date, slot.shift],
  )
  // everyone has a phone for push
  for (const [u, n] of [[boss, 'b'], [aki, 'a'], [ben, 'n'], [tester, 't']] as const)
    await t.as(u, `select public.save_push_subscription($1, 'k', 'a', 'ua')`, [`https://push.example.com/${n}`])
}, 60_000)

describe('連絡', () => {
  it('groups: everyone gets 全体; stores by home store / shifts; the shift group; 管理者 only for managers', async () => {
    const kinds = (rows: Inbox[]) => rows.map((r) => r.kind).sort()
    expect(kinds(await inbox(aki))).toEqual(['company', 'shift', 'store'])
    expect(kinds(await inbox(ben))).toEqual(['company', 'store'])
    const b = kinds(await inbox(boss))
    expect(b.filter((k) => k === 'store')).toHaveLength(2)
    expect(b).toContain('managers')
    expect(b.filter((k) => k === 'shift')).toHaveLength(2) // now + next
    await expect(t.as(visitor, `select * from public.chat_inbox()`)).rejects.toThrow(/not active/)
  })

  it('1-to-1 messages are private: not even managers read them', async () => {
    const dm = (await t.as<{ id: string }>(aki, `select public.chat_open_dm($1) as id`, [ben]))[0]!.id
    expect((await t.as<{ id: string }>(ben, `select public.chat_open_dm($1) as id`, [aki]))[0]!.id).toBe(dm)
    await send(aki, dm, 'こんにちは')
    expect(await t.as(boss, `select id from public.chat_messages where thread_id = $1`, [dm])).toEqual([])
    expect(await t.as(boss, `select id from public.chat_threads where id = $1`, [dm])).toEqual([])
    expect(await msgs(boss, dm)).toEqual([])
    await expect(send(boss, dm, 'のぞき')).rejects.toThrow(/not a member/)
    await expect(t.as(boss, `select public.chat_mark_read($1)`, [dm])).rejects.toThrow(/not a member/)
    expect((await msgs(ben, dm)).map((m) => m.body)).toEqual(['こんにちは'])
    expect(await t.as(aki, `select id from public.chat_revisions`).catch(() => 'denied')).toBe('denied')
  })

  it('push to the other members, unread counts and 既読', async () => {
    await t.admin(`delete from public.push_queue`)
    const company = (await inbox(aki)).find((r) => r.kind === 'company')!.id
    await send(boss, company, '全員へ')
    const q = await t.admin<{ user_id: string; kind: string }>(`select user_id, kind from public.push_queue order by user_id`)
    expect(q.map((r) => r.user_id).sort()).toEqual([aki, ben].sort()) // not the author; test accounts get no push
    expect(q.every((r) => r.kind === 'chat')).toBe(true)
    expect((await inbox(aki)).find((r) => r.kind === 'company')!.unread).toBe(1)
    await t.as(aki, `select public.chat_mark_read($1)`, [company])
    expect((await inbox(aki)).find((r) => r.kind === 'company')!.unread).toBe(0)
    expect((await msgs(boss, company))[0]!.read_count).toBe(1)
  })

  it('edit / recall within 1 minute, by the author only; the old text is kept but hidden', async () => {
    const dm = (await t.as<{ id: string }>(aki, `select public.chat_open_dm($1) as id`, [ben]))[0]!.id
    const id = await send(aki, dm, 'まちがい')
    await expect(t.as(ben, `select public.chat_change($1, 'x')`, [id])).rejects.toThrow(/not your message/)
    await t.as(aki, `select public.chat_change($1, '正しい')`, [id])
    expect((await msgs(ben, dm))[0]!.body).toBe('正しい')
    await t.as(aki, `select public.chat_change($1, null)`, [id])
    const [m] = await msgs(ben, dm)
    expect(m!.body).toBe('')
    expect(m!.recalled_at).not.toBeNull()
    expect(await t.as(ben, `select body from public.chat_messages where id = $1`, [id])).toEqual([{ body: '' }])
    expect((await t.admin<{ body: string }>(`select body from public.chat_revisions where message_id = $1 order by at`, [id])).map((r) => r.body)).toEqual(['まちがい', '正しい'])
    const late = await send(aki, dm, 'あとで')
    await t.admin(`update public.chat_messages set created_at = now() - interval '61 seconds' where id = $1`, [late])
    await expect(t.as(aki, `select public.chat_change($1, 'x')`, [late])).rejects.toThrow(/too_late/)
  })

  it('test accounts: no 1-to-1 with real people, no posts in groups', async () => {
    await expect(t.as(tester, `select public.chat_open_dm($1)`, [aki])).rejects.toThrow(/bad_person/)
    await expect(t.as(aki, `select public.chat_open_dm($1)`, [tester])).rejects.toThrow(/bad_person/)
    const company = (await inbox(tester)).find((r) => r.kind === 'company')!.id
    await expect(send(tester, company, 'x')).rejects.toThrow(/read only/)
  })

  it('staff write only 1-to-1 (staff or managers); groups are for managers only', async () => {
    const rows = await inbox(aki)
    for (const kind of ['company', 'store', 'shift']) {
      const id = rows.find((r) => r.kind === kind)!.id
      await expect(send(aki, id, 'グループへ')).rejects.toThrow(/groups_managers_only/)
      expect(await send(boss, id, '管理者から')).toBeTruthy()
    }
    const toBoss = (await t.as<{ id: string }>(aki, `select public.chat_open_dm($1) as id`, [boss]))[0]!.id
    expect(await send(aki, toBoss, '相談があります')).toBeTruthy()
    await expect(t.as(aki, `select public.chat_open_dm($1)`, [visitor])).rejects.toThrow(/bad_person/)
  })

  it('photos: only managers, only in groups; a photo alone is a message; hidden after a recall', async () => {
    const company = (await inbox(boss)).find((r) => r.kind === 'company')!.id
    const img = (thread: string) => `${thread}/${crypto.randomUUID()}.jpg`
    const sendImg = (u: string, thread: string, body: string, images: string[]) =>
      t.as<{ id: string }>(u, `select public.chat_send($1, $2, null, $3) as id`, [thread, body, images])
    const [m] = await sendImg(boss, company, '', [img(company), img(company)])
    const [row] = await t.as<{ body: string; images: string[] }>(aki, `select body, images from public.chat_thread_messages($1) where id = $2`, [company, m!.id])
    expect(row!.body).toBe('')
    expect(row!.images).toHaveLength(2)
    expect((await t.admin<{ data: { body: string } }>(`select data from public.push_queue where dedupe_key = $1`, [`chat:${m!.id}:${aki}`]))[0]!.data.body).toBe('📷')
    await expect(sendImg(boss, company, 'x', [`${crypto.randomUUID()}/${crypto.randomUUID()}.jpg`])).rejects.toThrow(/bad image path/)
    await expect(sendImg(boss, company, 'x', [1, 2, 3, 4, 5].map(() => img(company)))).rejects.toThrow(/too many images/)
    const dmBoss = (await t.as<{ id: string }>(aki, `select public.chat_open_dm($1) as id`, [boss]))[0]!.id
    await expect(sendImg(boss, dmBoss, 'x', [img(dmBoss)])).rejects.toThrow(/images_managers_only/)
    await expect(sendImg(aki, dmBoss, 'x', [img(dmBoss)])).rejects.toThrow(/images_managers_only/)
    await t.as(boss, `select public.chat_change($1, null)`, [m!.id])
    const [gone] = await t.as<{ images: string[] }>(aki, `select images from public.chat_thread_messages($1) where id = $2`, [company, m!.id])
    expect(gone!.images).toEqual([])
  })

  it('a retry with the same client id saves once; empty text is refused', async () => {
    const dm = (await t.as<{ id: string }>(ben, `select public.chat_open_dm($1) as id`, [aki]))[0]!.id
    const cid = '00000000-0000-4000-8000-000000000001'
    const a = await t.as<{ id: string }>(ben, `select public.chat_send($1, 'x', $2) as id`, [dm, cid])
    const b = await t.as<{ id: string }>(ben, `select public.chat_send($1, 'x', $2) as id`, [dm, cid])
    expect(a[0]!.id).toBe(b[0]!.id)
    await expect(send(ben, dm, '   ')).rejects.toThrow(/bad body/)
    expect(today).not.toBe('')
  })
})
