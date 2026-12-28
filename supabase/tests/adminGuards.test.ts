// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './harness'

// Only a system admin makes or locks system admins (migration 20261228000003).
let t: TestDb
let admin: string
let admin2: string
let manager: string
let staff: string
const setStatus = (by: string, who: string, s: string) => t.as(by, `update public.profiles set status = $2 where id = $1 returning status`, [who, s])

beforeAll(async () => {
  t = await createTestDb()
  admin = await t.createUser('admin@example.com', { display_name: 'A' })
  admin2 = await t.createUser('admin2@example.com', { display_name: 'B' })
  manager = await t.createUser('boss@example.com', { display_name: 'M' })
  staff = await t.createUser('staff@example.com', { display_name: 'S' })
  await t.admin(`update public.profiles set status = 'active'`)
  await t.admin(`update public.profiles set role = 'admin' where id in ($1, $2)`, [admin, admin2])
  await t.admin(`update public.profiles set role = 'manager' where id = $1`, [manager])
}, 60_000)

describe('system admin guards', () => {
  it('A1: managers can neither read nor write bootstrap_accounts; a system admin can', async () => {
    for (const u of [manager, staff]) {
      await expect(t.as(u, `insert into public.bootstrap_accounts (email, role) values ('x@example.com', 'admin')`)).rejects.toThrow(/row-level security/)
    }
    await t.as(admin, `insert into public.bootstrap_accounts (email, role) values ('new@example.com', 'manager')`)
    expect(await t.as(manager, `select * from public.bootstrap_accounts`)).toEqual([])
    expect(await t.as(manager, `update public.bootstrap_accounts set role = 'admin' returning role`)).toEqual([])
    const id = await t.createUser('new@example.com')
    expect(await t.admin(`select role, status from public.profiles where id = $1`, [id])).toEqual([{ role: 'manager', status: 'active' }])
  })

  it('A2: a manager cannot lock a system admin, another system admin can', async () => {
    await expect(setStatus(manager, admin, 'inactive')).rejects.toThrow(/only a system admin/)
    await expect(t.as(manager, `update public.profiles set email = 'x@example.com' where id = $1`, [admin])).rejects.toThrow(/only a system admin/)
    expect(await setStatus(admin, admin2, 'inactive')).toEqual([{ status: 'inactive' }])
  })

  it('managers still manage everybody else', async () => {
    expect(await setStatus(manager, staff, 'inactive')).toEqual([{ status: 'inactive' }])
    expect(await setStatus(manager, staff, 'active')).toEqual([{ status: 'active' }])
    expect(await t.as(manager, `update public.profiles set role = 'manager' where id = $1 returning role`, [staff])).toEqual([{ role: 'manager' }])
  })
})
