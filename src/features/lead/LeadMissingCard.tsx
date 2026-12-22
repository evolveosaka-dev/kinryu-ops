import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { leadSlotAt, slotRank, slotsBetween } from '../../domain/shiftLead'
import { minuteNow, shiftDuty } from '../../domain/storeLeads'
import { addDays, formatShortDate } from '../../domain/time'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useStoreLeads } from './data'

/** ホーム (managers): shifts from now to 2 days ahead where a store has no 責任者 / サブ責任者 (dates with a shift table). */
export function LeadMissingCard() {
  const { t } = useTranslation('manager')
  const { t: tc } = useTranslation()
  const now = leadSlotAt(new Date())
  const to = addDays(now.businessDate, 2)
  const rows = useStoreLeads(now.businessDate, to)
  const dates = useQuery({
    queryKey: ['shift_assignments', 'lead-dates', now.businessDate],
    staleTime: 5 * 60 * 1000,
    queryFn: async () =>
      new Set(
        unwrap<{ business_date: string }[]>(
          await supabase.from('shift_assignments').select('business_date').gte('business_date', now.businessDate).lte('business_date', to),
        ).map((r) => r.business_date),
      ),
  })
  if (!rows.data || !dates.data) return null
  const minute = minuteNow(now.businessDate)
  const missing = slotsBetween(now.businessDate, to).filter((s) => {
    if (!dates.data.has(s.businessDate) || slotRank(s.businessDate, s.shift) < slotRank(now.businessDate, now.shift)) return false
    const isNow = s.businessDate === now.businessDate && s.shift === now.shift
    const duty = shiftDuty(rows.data, s.businessDate, s.shift)
    return Object.values(duty.stores).some((segs) => segs.some((x) => !x.name && (!isNow || x.to > minute)))
  })
  if (missing.length === 0) return null
  return (
    <Link to="/lead-missing" className="flex items-center gap-3 rounded-2xl border-2 border-red-400 bg-red-50 px-4 py-3 font-bold text-red-900">
      <span aria-hidden className="text-2xl">
        👔
      </span>
      <span className="flex-1">
        {t('duty.homeMissing', { n: missing.length })}
        <span className="block text-sm font-normal">
          {missing
            .slice(0, 4)
            .map((s) => `${formatShortDate(s.businessDate)} ${tc(`shift.${s.shift}`)}`)
            .join('、')}
          {missing.length > 4 && ' …'}
        </span>
      </span>
      <span aria-hidden className="text-xl">
        ›
      </span>
    </Link>
  )
}
