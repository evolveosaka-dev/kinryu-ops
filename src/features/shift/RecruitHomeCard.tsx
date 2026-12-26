import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useMe } from '../../app/auth'
import { today, useRecruits } from './changeData'
import { canApply, newAnswer, useOpenShifts } from './openShiftData'

/** Home: open 代わり募集 I could take, and my report decided in the last day. */
export function RecruitHomeCard() {
  const { t } = useTranslation('shift')
  const me = useMe()
  const recruits = useRecruits(Boolean(me.roster_name))
  const open = (recruits.data ?? []).filter((r) => r.status === 'open' && !r.my_offer_id && !r.designated && r.my_over_min === null)
  const named = (recruits.data ?? []).filter((r) => r.status === 'open' && r.designated && r.my_consent === 'pending')
  const covering = (recruits.data ?? []).filter((r) => r.assigned && r.business_date >= today())
  const shifts = useOpenShifts(Boolean(me.roster_name)).data ?? []
  const missing = shifts.filter(canApply)
  const got = shifts.filter((o) => newAnswer(o, 'approved')).length
  const notGot = shifts.filter((o) => newAnswer(o, 'declined')).length
  const lost = shifts.filter((o) => newAnswer(o, 'cancelled')).length
  if (!got && !notGot && !lost && !missing.length && !open.length && !covering.length && !named.length) return null
  return (
    <Link to="/absence?tab=recruit" className="flex items-center gap-3 rounded-2xl border-2 border-sky-400 bg-sky-50 px-4 py-3 font-bold text-sky-950">
      <span aria-hidden className="text-2xl">
        🙋
      </span>
      <span className="flex-1">
        {named.length > 0 && <span className="block">🤝 {t('change.homeNamed', { name: named[0]!.roster_name })}</span>}
        {got > 0 && <span className="block text-green-800">✅ {t('open.homeGot', { n: got })}</span>}
        {lost > 0 && <span className="block text-red-800">⚠️ {t('open.homeCancelled', { n: lost })}</span>}
        {notGot > 0 && <span className="block text-slate-700">{t('open.homeNot', { n: notGot })}</span>}
        {missing.length > 0 && <span className="block">📢 {t('open.home', { n: missing.length })}</span>}
        {open.length > 0 && <span className="block">{t('change.homeRecruit', { n: open.length })}</span>}
        {covering.length > 0 && <span className="block text-green-800">✅ {t('change.homeCovering', { n: covering.length })}</span>}
      </span>
      <span aria-hidden className="text-xl">
        ›
      </span>
    </Link>
  )
}

