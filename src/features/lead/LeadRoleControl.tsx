import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ErrorBox } from '../../components/ui'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import type { RosterEntry } from '../../lib/types'

export type LeadEntry = Pick<RosterEntry, 'id' | 'name' | 'lead_role' | 'lead_rank'>
const RANKS = Array.from({ length: 20 }, (_, i) => i + 1)

/** staff_roster rows with their 責任者 / サブ責任者 setting (managers). */
// eslint-disable-next-line react-refresh/only-export-components
export function useLeadEntries() {
  return useQuery({
    queryKey: ['staff_roster', 'lead-roles'],
    queryFn: async () => unwrap<LeadEntry[]>(await supabase.from('staff_roster').select('id, name, lead_role, lead_rank')),
  })
}

/**
 * 責任者 / サブ責任者 of one shift-table name (owner, 2026-12-22): one of the two boxes + 優先順位
 * (1 = first; when several work at the same time, the first one is shown).
 */
export function LeadRoleControl({ entry }: { entry: LeadEntry }) {
  const { t } = useTranslation('manager')
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: async (patch: Pick<RosterEntry, 'lead_role' | 'lead_rank'>) => unwrap(await supabase.from('staff_roster').update(patch).eq('id', entry.id)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['staff_roster'] })
      void queryClient.invalidateQueries({ queryKey: ['store_leads'] })
      void queryClient.invalidateQueries({ queryKey: ['profiles', 'lead-people'] })
    },
  })
  const role = entry.lead_role ?? null
  const choose = (r: 'chief' | 'sub', on: boolean) => save.mutate(on ? { lead_role: r, lead_rank: entry.lead_rank ?? 1 } : { lead_role: null, lead_rank: null })
  const box = (r: 'chief' | 'sub', label: string) => (
    <label className="flex min-h-10 items-center gap-1.5 text-sm font-bold">
      <input type="checkbox" className="size-5 accent-brand" disabled={save.isPending} checked={role === r} onChange={(e) => choose(r, e.target.checked)} />
      {label}
    </label>
  )
  return (
    <div className={cx('flex flex-col gap-1 rounded-lg p-2', role ? 'bg-amber-50' : 'bg-slate-50')}>
      <div className="flex flex-wrap items-center gap-x-4">
        {box('chief', `👔 ${t('leadRole.chief')}`)}
        {box('sub', `🔸 ${t('leadRole.sub')}`)}
        {role && (
          <label className="flex items-center gap-1 text-sm font-bold">
            {t('leadRole.rank')}
            <select
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-2"
              value={entry.lead_rank ?? 1}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ lead_role: role, lead_rank: Number(e.target.value) })}
            >
              {RANKS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {save.error && <ErrorBox message={errorMessage(save.error)} />}
    </div>
  )
}
