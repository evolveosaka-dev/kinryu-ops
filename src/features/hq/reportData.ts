import { useQuery } from '@tanstack/react-query'
import type { IncidentKind } from '../../domain/incident'
import type { Shift } from '../../domain/types'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'

/** Kinds 金龍本部 is told about (labels = incident.kinds); same list as the SQL check of hq_reports. */
export const HQ_KINDS: IncidentKind[] = ['equipment', 'complaint', 'injury', 'foreign_object', 'food_poisoning', 'payment', 'other']

export interface HqReport {
  id: string
  report_no: number
  /** null for messages of 金龍本部 (to_role) */
  store_id: string | null
  kind: IncidentKind | null
  urgent: boolean
  body: string
  original_text: string | null
  incident_id: string | null
  created_by: string | null
  created_name: string
  status: 'open' | 'confirmed' | 'closed'
  confirmed_name: string | null
  confirmed_at: string | null
  is_test: boolean
  /** message of 金龍本部 to the 責任者 of a shift / to all 管理者; null = report of a store to 金龍本部 */
  to_role: 'lead' | 'manager' | null
  slot_date: string | null
  slot_shift: Shift | null
  lead_name: string | null
  created_at: string
}

export interface HqMessage {
  id: number
  author_id: string | null
  author_name: string
  side: 'hq' | 'store'
  event: 'confirmed' | 'closed' | 'reopened' | null
  body: string | null
  original_text: string | null
  created_at: string
}

export interface HqAccess {
  can_send: boolean
  open: boolean
  accounts: number
  receivers: number
}

export const useHqAccess = () =>
  useQuery({
    queryKey: ['hq', 'access'],
    staleTime: 60 * 1000,
    queryFn: async () => unwrap<HqAccess>(await supabase.rpc('hq_report_access')),
  })

export interface HqTarget {
  date: string
  shift: Shift
  /** missing = nobody */
  name?: string
  account?: boolean
  push?: boolean
}

export interface HqTargets {
  test: boolean
  managers: number
  managers_push: number
  now: HqTarget
  next: HqTarget
}

/** Whom 金龍本部 can write to. */
export const useHqTargets = () =>
  useQuery({
    queryKey: ['hq', 'targets'],
    refetchInterval: 60 * 1000,
    queryFn: async () => unwrap<HqTargets>(await supabase.rpc('hq_message_targets')),
  })

/** Reports I may see (RLS), newest first. */
export const useHqReports = () =>
  useQuery({
    queryKey: ['hq', 'reports'],
    refetchInterval: 60 * 1000,
    queryFn: async () => unwrap<HqReport[]>(await supabase.from('hq_reports').select('*').order('created_at', { ascending: false }).limit(100)),
  })

export const useHqMessages = (id: string) =>
  useQuery({
    queryKey: ['hq', 'messages', id],
    refetchInterval: 15 * 1000,
    queryFn: async () => unwrap<HqMessage[]>(await supabase.from('hq_report_messages').select('*').eq('report_id', id).order('id')),
  })
