import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { CoverProblem } from '../../domain/shiftChange'
import type { Shift } from '../../domain/types'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'

// 足りない日の募集 (migration 20261226000001): shifts that still need people in the workbook.

interface Slot {
  id: string
  business_date: string
  shift: Shift
  store_mark: string
  start_min: number
  end_min: number
  /** places still free */
  free: number
}
export interface OpenShift extends Slot {
  /** people waiting for a decision */
  applicants: number
  my_application: string | null
  my_status: 'applied' | 'approved' | 'declined' | 'cancelled' | null
  my_decided_at: string | null
  /** why I cannot take it */
  problem: CoverProblem | null
}
/** the person's cell in the shift workbook on Office 365 */
export type ExcelState = 'waiting' | 'writing' | 'done' | 'conflict' | 'no_column'
export interface OpenShiftAdmin extends Slot {
  needed: number
  closed: boolean
  applications: { id: string; name: string; status: 'applied' | 'approved' | 'cancelled'; applied_at: string; problem: CoverProblem | null; excel: ExcelState | null; excel_error: string | null; cell: string }[]
}

export function useOpenShifts(enabled = true) {
  return useQuery({
    queryKey: ['open_shifts', 'mine'],
    enabled,
    staleTime: 30_000,
    refetchInterval: 2 * 60_000,
    queryFn: async () => unwrap<OpenShift[]>(await supabase.rpc('open_shift_list')),
  })
}

/** 応募 no manager has decided yet */
export const waitingApplications = (list: OpenShiftAdmin[]) => list.reduce((n, o) => n + o.applications.filter((x) => x.status === 'applied').length, 0)

export function useOpenShiftsAdmin(enabled = true) {
  return useQuery({
    queryKey: ['open_shifts', 'admin'],
    enabled,
    refetchInterval: 60_000,
    queryFn: async () => unwrap<OpenShiftAdmin[]>(await supabase.rpc('open_shift_admin')),
  })
}

export function useRefreshOpenShifts() {
  const queryClient = useQueryClient()
  return () => {
    for (const k of ['open_shifts', 'shift_assignments']) void queryClient.invalidateQueries({ queryKey: [k] })
  }
}

/** Shifts I may apply for now. */
export const canApply = (o: OpenShift) => o.free > 0 && !o.problem && o.my_status === null

/** Decided in the last 3 days (Home). */
export const newAnswer = (o: OpenShift, status: 'approved' | 'declined' | 'cancelled') =>
  o.my_status === status && o.my_decided_at !== null && Date.now() - Date.parse(o.my_decided_at) < 3 * 86400_000
