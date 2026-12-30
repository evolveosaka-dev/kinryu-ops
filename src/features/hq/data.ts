import { useQuery } from '@tanstack/react-query'
import type { HqBand } from '../../domain/hqDuty'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'

export interface HqNowRow {
  kind: 'now' | 'next' | 'backup'
  contact_id: string | null
  name: string | null
  job: string | null
  /** only for 管理者, 金龍本部 and the 責任者 / サブ責任者 on duty (decided in the database) */
  phone: string | null
  line_ok: boolean | null
  starts_at: string | null
  ends_at: string | null
  from_backup: boolean
  can_call: boolean
}

export interface HqContact {
  id: string
  name: string
  job: string | null
  phone: string | null
  line_ok: boolean
  consent: boolean
  is_backup: boolean
  active: boolean
  changed_by: string | null
  updated_at: string
}

export interface HqCell {
  business_date: string
  band_id: string
  start_min: number
  end_min: number
  contact_id: string | null
}

export interface HqDay {
  business_date: string
  cells: Record<string, string | null>
  note: string | null
  /** 🧪 filled in as an example, not decided by 金龍本部 yet */
  is_sample: boolean
  changed_by: string | null
  updated_at: string
}

export type HqResult = 'reached' | 'no_answer' | 'sent' | 'not_sent'
export interface HqCall {
  id: string
  contact_id: string | null
  contact_name: string
  method: 'phone' | 'line'
  user_name: string
  at: string
  result: HqResult | null
}

export const useHqNow = () =>
  useQuery({
    queryKey: ['hq', 'now'],
    staleTime: 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    queryFn: async () => unwrap<HqNowRow[]>(await supabase.rpc('hq_now')),
  })

/** My calls of the last 30 minutes that still need an answer. */
export const useHqOpenCall = (enabled: boolean, userId: string) =>
  useQuery({
    queryKey: ['hq', 'open-call', userId],
    enabled,
    queryFn: async () =>
      unwrap<HqCall[]>(
        await supabase
          .from('hq_call_log')
          .select('id, contact_id, contact_name, method, user_name, at, result')
          .eq('user_id', userId)
          .is('result', null)
          .gte('at', new Date(Date.now() - 30 * 60_000).toISOString())
          .order('at', { ascending: false })
          .limit(1),
      ),
  })

export const useHqContacts = () =>
  useQuery({
    queryKey: ['hq', 'contacts'],
    queryFn: async () => unwrap<HqContact[]>(await supabase.from('hq_contacts').select('*').order('sort_order').order('name')),
  })

export const useHqBands = () =>
  useQuery({
    queryKey: ['hq', 'bands'],
    queryFn: async () => unwrap<(HqBand & { id: string })[]>(await supabase.from('hq_duty_bands').select('id, start_min, end_min, days').order('start_min')),
  })

export const useHqPlan = (from: string, to: string) =>
  useQuery({
    queryKey: ['hq', 'plan', from, to],
    queryFn: async () => {
      const [cells, days] = await Promise.all([
        supabase.rpc('hq_schedule', { p_from: from, p_to: to }),
        supabase.from('hq_duty_days').select('business_date, cells, note, is_sample, changed_by, updated_at').gte('business_date', from).lte('business_date', to),
      ])
      return { cells: unwrap<HqCell[]>(cells), days: unwrap<HqDay[]>(days) }
    },
  })

export const useHqCalls = () =>
  useQuery({
    queryKey: ['hq', 'calls'],
    queryFn: async () =>
      unwrap<HqCall[]>(await supabase.from('hq_call_log').select('id, contact_id, contact_name, method, user_name, at, result').order('at', { ascending: false }).limit(100)),
  })
