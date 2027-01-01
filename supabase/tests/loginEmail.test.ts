// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// A 管理者 moves an account to a new login e-mail (migration 20270101000001).
let t: TestDb
let admin: string
let manager: string
let manager2: string
let staff: string
let other: string
const check = async (by: string, who: string, mail: string) =>
  (await t.admin<{ e: string | null }>(`select public.login_email_change_error($1, $2, $3) e`, [by, who, mail]))[0]!.e

beforeAll(async () => {
  t = await createTestDb()
  admin = await t.createUser('admin@kinryu.test')
  manager = await t.createUser('boss@kinryu.test')
  manager2 = await t.createUser('boss2@kinryu.test')
  staff = await t.createUser('staff@kinryu.test')
  other = await t.createUser('other@kinryu.test')
  await t.admin(`update public.profiles set status = 'active'`)
  await t.admin(`update public.profiles set role = 'admin' where id = $1`, [admin])
  await t.admin(`update public.profiles set role = 'manager' where id in ($1, $2)`, [manager, manager2])
}, 60_000)

describe('login e-mail change', () => {
  it('only managers, never for themselves; manager accounts only by a system admin', async () => {
    expect(await check(staff, other, 'new@kinryu.test')).toBe('forbidden')
    expect(await check(manager, manager, 'new@kinryu.test')).toBe('forbidden')
    expect(await check(manager, manager2, 'new@kinryu.test')).toBe('admin_only')
    expect(await check(manager, admin, 'new@kinryu.test')).toBe('admin_only')
    expect(await check(admin, manager, 'new@kinryu.test')).toBeNull()
    expect(await check(manager, staff, 'new@kinryu.test')).toBeNull()
  })

  it('refuses a bad, unchanged or used address', async () => {
    expect(await check(manager, staff, 'nonsense')).toBe('bad_email')
    expect(await check(manager, staff, ' Staff@kinryu.test ')).toBe('same_email')
    expect(await check(manager, staff, 'OTHER@kinryu.test')).toBe('email_taken')
  })

  it('a locked account stays locked', async () => {
    await t.admin(`update public.profiles set status = 'inactive' where id = $1`, [other])
    expect(await check(manager, other, 'new@kinryu.test')).toBe('forbidden')
  })

  it('signed-in users cannot call the functions directly', async () => {
    for (const u of [staff, manager, admin]) {
      await expect(t.as(u, `select public.login_email_change_error($1, $2, 'new@kinryu.test')`, [u, staff])).rejects.toThrow(/permission denied/)
      await expect(t.as(u, `select public.finish_login_email_change($1, $2, 'new@kinryu.test')`, [u, staff])).rejects.toThrow(/permission denied/)
    }
  })

  it('unlinks Google, signs out, updates the profile and writes the history', async () => {
    await t.admin(`insert into auth.identities (user_id, provider) values ($1, 'google'), ($1, 'email'), ($2, 'google')`, [staff, manager])
    await t.admin(`insert into auth.sessions (user_id) values ($1), ($1), ($2)`, [staff, manager])
    // the Edge Function has already changed auth.users at this point
    await t.admin(`update auth.users set email = 'new@kinryu.test' where id = $1`, [staff])
    await t.admin(`select public.finish_login_email_change($1, $2, ' New@kinryu.test ')`, [manager, staff])

    expect(await t.admin(`select provider from auth.identities where user_id = $1`, [staff])).toEqual([{ provider: 'email' }])
    expect(await t.admin(`select count(*)::int n from auth.identities where user_id = $1`, [manager])).toEqual([{ n: 1 }])
    expect(await t.admin(`select user_id from auth.sessions`)).toEqual([{ user_id: manager }])
    expect(await t.admin(`select email, status from public.profiles where id = $1`, [staff])).toEqual([{ email: 'new@kinryu.test', status: 'active' }])
    expect(await t.as(manager, `select actor_id, diff from public.audit_log where action = 'login_email'`)).toEqual([
      { actor_id: manager, diff: { email: ['staff@kinryu.test', 'new@kinryu.test'] } },
    ])
    expect(await t.as(staff, `select 1 from public.audit_log where action = 'login_email'`)).toEqual([])
  })
})
