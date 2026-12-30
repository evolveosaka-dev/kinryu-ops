import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useAuth } from '../../app/auth'
import { addDays } from '../../domain/time'
import { supabase } from '../../lib/supabase'
import { useOpenShiftsAdmin, waitingApplications } from '../shift/openShiftData'
import { today } from './data'

type Counted = PromiseLike<{ count: number | null; error: { message: string } | null }>
async function count(q: Counted): Promise<number> {
  const { count: n, error } = await q
  if (error) throw new Error(error.message)
  return n ?? 0
}
/** undefined = still loading; a list that cannot be read counts 0 so that the others still show. */
const value = (q: UseQueryResult<number>) => q.data ?? (q.isError ? 0 : undefined)

/**
 * Things waiting for a 管理者 (owner, 2026-12-30: the number on the app icon keeps them until they are decided):
 * 休み・遅刻・交換の連絡, 足りない日への応募, 忘れ物の承認, 新規登録. Same rules as 管理 → 要対応 (DashboardPage).
 * Each key starts like the list it counts, so a decision there refreshes the number at once. Others: always 0.
 */
export function useApprovals(): number | undefined {
  const { isManager, profile } = useAuth()
  const tester = profile?.is_test_account ?? false
  const opts = { enabled: isManager, refetchInterval: 60_000 }
  const from = addDays(today(), -1)
  const to = addDays(today(), 60)
  const changes = useQuery({
    ...opts,
    queryKey: ['shift_changes', 'waiting_count', from, to, tester],
    queryFn: () =>
      count(
        supabase
          .from('shift_changes')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'open')
          .in('is_test', tester ? [true, false] : [false])
          .gte('business_date', from)
          .lte('business_date', to),
      ),
  })
  const lost = useQuery({
    ...opts,
    queryKey: ['lost_items', 'waiting_count'],
    queryFn: () => count(supabase.from('lost_items').select('id', { count: 'exact', head: true }).eq('approval', 'pending').not('status', 'in', '(stored,awaiting)')),
  })
  const users = useQuery({
    ...opts,
    queryKey: ['profiles', 'waiting_count'],
    queryFn: () => count(supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('status', 'pending')),
  })
  const open = useOpenShiftsAdmin(isManager)
  if (!isManager) return 0
  const parts = [value(changes), value(lost), value(users), open.data ? waitingApplications(open.data) : open.isError ? 0 : undefined]
  return parts.some((n) => n === undefined) ? undefined : parts.reduce<number>((s, n) => s + n!, 0)
}
