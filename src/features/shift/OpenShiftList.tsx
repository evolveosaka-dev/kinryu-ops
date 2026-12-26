import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useMe } from '../../app/auth'
import { useToast } from '../../components/Toast'
import { Button, ErrorBox, SectionTitle, Spinner } from '../../components/ui'
import { chainMinutes, LONG_CHAIN_MIN } from '../../domain/schedule'
import { coverProblemOf } from '../../domain/shiftChange'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useMySchedule } from '../schedule/data'
import { ShiftChip, StoreLabel, TimeRange } from '../schedule/parts'
import { hours, useDayLabel } from '../schedule/style'
import { canApply, useOpenShifts, useRefreshOpenShifts, type OpenShift } from './openShiftData'
import { useProblemText } from './changeData'

function Item({ o, chain }: { o: OpenShift; chain: number }) {
  const { t } = useTranslation('shift')
  const toast = useToast()
  const dayLabel = useDayLabel()
  const problemText = useProblemText()
  const refresh = useRefreshOpenShifts()
  const apply = useMutation({
    mutationFn: async () => unwrap(await supabase.rpc('apply_open_shift', { p_open: o.id })),
    onSuccess: () => {
      toast(t('open.appliedToast'))
      refresh()
    },
    onError: refresh,
  })
  const withdraw = useMutation({
    mutationFn: async () => unwrap(await supabase.rpc('withdraw_open_shift', { p_application: o.my_application })),
    onSettled: refresh,
  })
  const err = apply.error ?? withdraw.error
  const bad = err ? coverProblemOf(err) : null
  return (
    <li className={cx('flex flex-col gap-2 rounded-xl border p-3', o.my_status === 'approved' ? 'border-green-400 bg-white' : o.problem ? 'border-line bg-surface' : 'border-line bg-white')}>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <b>{dayLabel(o.business_date)}</b>
        <ShiftChip shift={o.shift} />
        <TimeRange a={o} />
        <StoreLabel mark={o.store_mark} />
      </span>
      {o.free > 0 && (
        <span className="text-sm">
          <b className="text-red-700">{t('open.free', { n: o.free })}</b>
          {o.applicants > 0 && ` ・ ${t('open.applicants', { n: o.applicants })}`}
        </span>
      )}
      {o.my_status === 'approved' && <p className="font-bold text-green-800">✅ {t('open.approved')}</p>}
      {o.my_status === 'applied' && (
        <>
          <p className="font-bold text-brand-dark">⏳ {t('open.waiting')}</p>
          <Button variant="secondary" className="min-h-10 py-1 text-sm" onClick={() => withdraw.mutate()} disabled={withdraw.isPending}>
            {t('open.withdraw')}
          </Button>
        </>
      )}
      {o.my_status === 'declined' && <p className="text-sm text-muted">{t('open.declined')}</p>}
      {o.my_status === 'cancelled' && <p className="text-sm font-bold text-red-800">⚠️ {t('open.cancelled')}</p>}
      {o.problem && o.my_status === null && (
        <p className="text-sm font-bold text-slate-600">
          ✗ {o.problem.problem === 'busy' ? t('open.busy') : o.problem.problem === 'visa' ? t('open.visa', { h: Math.round((o.problem.minutes! / 60) * 10) / 10 }) : problemText(o.problem)}
        </p>
      )}
      {canApply(o) && (
        <>
          {chain >= LONG_CHAIN_MIN && <p className="rounded-lg bg-amber-50 px-2 py-1 text-sm font-bold text-amber-900">⚠️ {t('schedule.long', { h: hours(chain) })}</p>}
          <Button onClick={() => apply.mutate()} disabled={apply.isPending}>
            🙋 {t('open.apply')}
          </Button>
        </>
      )}
      {err && <ErrorBox message={bad ? problemText(bad) : /not open/.test(errorMessage(err)) ? t('open.gone') : errorMessage(err)} />}
    </li>
  )
}

/** 人が足りない日: everyone may apply, a manager approves. Shown above 代わり募集; nothing when nobody is missing. */
export function OpenShiftList() {
  const { t } = useTranslation('shift')
  const me = useMe()
  const list = useOpenShifts()
  const schedule = useMySchedule(me.roster_name)
  if (list.isLoading || schedule.isLoading) return <Spinner />
  if (list.error) return <ErrorBox message={errorMessage(list.error)} />
  const all = list.data ?? []
  if (all.length === 0) return null
  const blocked = all.filter((o) => o.my_status === null && o.problem)
  const shown = all.filter((o) => !blocked.includes(o))
  const item = (o: OpenShift) => {
    const part = { ...o, original_end_min: null }
    return <Item key={o.id} o={o} chain={canApply(o) ? (chainMinutes([...(schedule.data ?? []), part]).get(part) ?? 0) : 0} />
  }
  return (
    <section className="flex flex-col gap-2">
      <SectionTitle>📢 {t('open.title')}</SectionTitle>
      <p className="text-sm text-muted">{t('open.help')}</p>
      {shown.length > 0 ? <ul className="flex flex-col gap-2">{shown.map(item)}</ul> : <p className="rounded-xl bg-surface p-4 text-center text-muted">{t('open.none')}</p>}
      {blocked.length > 0 && (
        <details className="rounded-xl border border-line bg-white p-3">
          <summary className="cursor-pointer font-bold">{t('open.blocked', { n: blocked.length })}</summary>
          <ul className="mt-2 flex flex-col gap-2">{blocked.map(item)}</ul>
        </details>
      )}
    </section>
  )
}
