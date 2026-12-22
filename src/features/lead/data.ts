import { useQuery } from '@tanstack/react-query'
import type { StoreLeadRow } from '../../domain/storeLeads'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'

/** 責任者 / サブ責任者 candidates working each date × shift × store (RPC store_leads_between, ≤ 62 days). */
export function useStoreLeads(from: string, to: string, opts: { refetchMinutes?: number } = {}) {
  return useQuery({
    queryKey: ['store_leads', from, to],
    staleTime: 60 * 1000,
    refetchInterval: opts.refetchMinutes ? opts.refetchMinutes * 60 * 1000 : false,
    queryFn: async () => unwrap<StoreLeadRow[]>(await supabase.rpc('store_leads_between', { p_from: from, p_to: to })),
  })
}
