import { useTranslation } from 'react-i18next'
import { useAuth } from '../../app/auth'
import { isPublished, publishDate } from '../../domain/shiftPublish'
import { nextMonth } from '../../domain/shiftRequest'
import { tokyoParts } from '../../domain/time'

/**
 * 勤務予定 / 全店舗シフト: staff read when the next month is shown (the 25th);
 * managers looking at a month that staff cannot see yet are told so.
 */
export function PublishNote({ month }: { month: string }) {
  const { t } = useTranslation('shift')
  const { isManager } = useAuth()
  const today = tokyoParts(new Date()).date
  const target = isManager ? month : nextMonth(today)
  if (isPublished(target, today) || (!isManager && month !== `${today.slice(0, 7)}-01`)) return null
  const d = publishDate(target)
  return (
    <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900">
      🔒 {t(isManager ? 'publish.manager' : 'publish.staff', { m: Number(target.slice(5, 7)), month: t('monthLabel', { y: target.slice(0, 4), m: Number(target.slice(5, 7)) }), date: `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` })}
    </p>
  )
}
