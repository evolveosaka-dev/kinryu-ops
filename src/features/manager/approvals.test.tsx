import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({ isManager: true, counts: {} as Record<string, number>, fail: '', calls: [] as string[] }))
vi.mock('../../app/auth', () => ({ useAuth: () => ({ isManager: s.isManager, profile: { id: 'm', is_test_account: false } }) }))
vi.mock('../../lib/supabase', () => {
  const table = (name: string) => {
    s.calls.push(name)
    const q: Record<string, unknown> = {}
    for (const k of ['select', 'eq', 'in', 'not', 'gte', 'lte']) q[k] = () => q
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(s.fail === name ? { count: null, error: { message: 'x' } } : { count: s.counts[name] ?? 0, error: null }).then(ok)
    return q
  }
  const app = (status: string) => ({ status })
  return { supabase: { from: table, rpc: async (n: string) => (s.calls.push(n), { data: [{ applications: [app('applied'), app('approved')] }, { applications: [app('applied')] }], error: null }) } }
})
import { useApprovals } from './approvals'

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const run = (c = client()) => ({ c, ...renderHook(() => useApprovals(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={c}>{children}</QueryClientProvider> }) })
beforeEach(() => Object.assign(s, { isManager: true, counts: { shift_changes: 3, lost_items: 1, profiles: 2 }, fail: '', calls: [] }))

describe('things waiting for a 管理者', () => {
  it('adds the four lists, unknown until all are loaded', async () => {
    const { result } = run()
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toBe(3 + 1 + 2 + 2))
  })

  it('goes down when the list of absences is refreshed after a decision', async () => {
    const { result, c } = run()
    await waitFor(() => expect(result.current).toBe(8))
    s.counts.shift_changes = 2
    await c.invalidateQueries({ queryKey: ['shift_changes'] })
    await waitFor(() => expect(result.current).toBe(7))
  })

  it('still counts the others when one list fails', async () => {
    s.fail = 'lost_items'
    const { result } = run()
    await waitFor(() => expect(result.current).toBe(7))
  })

  it('is 0 for staff and asks the server nothing', () => {
    s.isManager = false
    expect(run().result.current).toBe(0)
    expect(s.calls).toEqual([])
  })
})
