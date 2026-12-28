// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Reminder mails to turn notifications on (migration 20261228000005).
let t: TestDb
let a: string
const claim = async () => (await t.admin<{ email: string; round: number }>(`select email, round from public.claim_setup_reminders() order by email`)).map((r) => `${r.email.split('@')[0]}:${r.round}`)
const later = (days: number) => t.admin(`update public.setup_reminders set sent_at = sent_at - make_interval(days => $1)`, [days])

beforeAll(async () => {
  t = await createTestDb()
  a = await t.createUser('a@mail.jp')
  const b = await t.createUser('b@mail.jp')
  const on = await t.createUser('on@mail.jp')
  const visitor = await t.createUser('visitor@mail.jp')
  const tester = await t.createUser('tester@mail.jp')
  const gone = await t.createUser('gone@mail.jp')
  await t.createUser('pending@mail.jp')
  const fake = await t.createUser('fake@example.com')
  await t.admin(`update public.profiles set status = 'active', created_at = now() - interval '1 day' where id = any($1)`, [[a, b, on, visitor, tester, gone, fake]])
  await t.admin(`update public.profiles set role = 'visitor' where id = $1`, [visitor])
  await t.admin(`update public.profiles set is_test_account = true where id = $1`, [tester])
  await t.admin(`update public.profiles set status = 'inactive' where id = $1`, [gone])
  await t.as(on, `select public.save_push_subscription('https://push.example/on', 'k', 'a')`)
}, 60_000)

describe('setup reminder', () => {
  it('sends nothing before the start', async () => {
    expect(await claim()).toEqual([])
  })

  it('first mail once, second after 3 days only to those still without notifications, then never again', async () => {
    await t.admin(`insert into public.app_kv (key, value) values ('setup_reminder_start', now()::text)`)
    expect(await claim()).toEqual(['a:1', 'b:1'])
    expect(await claim()).toEqual([])
    await later(2)
    expect(await claim()).toEqual([])
    await later(1)
    await t.as(a, `select public.save_push_subscription('https://push.example/a', 'k', 'a')`)
    expect(await claim()).toEqual(['b:2'])
    await later(30)
    expect(await claim()).toEqual([])
  })

  it('is closed to the app', async () => {
    await expect(t.as(a, `select * from public.claim_setup_reminders()`)).rejects.toThrow(/permission denied/)
    await expect(t.as(a, `select * from public.setup_reminders`)).rejects.toThrow(/permission denied/)
  })
})
