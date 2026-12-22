import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ShiftLead } from '../../domain/shiftLead'
import type { StoreLeadRow } from '../../domain/storeLeads'
import type { Shift } from '../../domain/types'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'

/** シフト担当 per date × shift (RPC shift_leads_between: staff, managers, 金龍社; at most 62 days). */
export function useShiftLeads(from: string, to: string, opts: { refetchMinutes?: number } = {}) {
  return useQuery({
    queryKey: ['shift_leads', from, to],
    staleTime: 60 * 1000,
    refetchInterval: opts.refetchMinutes ? opts.refetchMinutes * 60 * 1000 : false,
    queryFn: async () => unwrap<ShiftLead[]>(await supabase.rpc('shift_leads_between', { p_from: from, p_to: to })),
  })
}

/** Managers: set (name) or clear (null) one slot. Error: not_lead_candidate. */
export function useSetShiftLead() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ date, shift, name }: { date: string; shift: Shift; name: string | null }) =>
      unwrap(await supabase.rpc('set_shift_lead', { p_date: date, p_shift: shift, p_name: name })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['shift_leads'] }),
  })
}


/** 責任者 / サブ責任者 candidates working each date × shift × store (RPC store_leads_between, ≤ 62 days). */
export function useStoreLeads(from: string, to: string, opts: { refetchMinutes?: number } = {}) {
  return useQuery({
    queryKey: ['store_leads', from, to],
    staleTime: 60 * 1000,
    refetchInterval: opts.refetchMinutes ? opts.refetchMinutes * 60 * 1000 : false,
    queryFn: async () => unwrap<StoreLeadRow[]>(await supabase.rpc('store_leads_between', { p_from: from, p_to: to })),
  })
}
