import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useToast } from '../../components/Toast'
import { Button, ErrorBox, Spinner } from '../../components/ui'
import { coverProblemOf } from '../../domain/shiftChange'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { ShiftChip, StoreLabel, TimeRange } from '../schedule/parts'
import { useDayLabel } from '../schedule/style'
import { useProblemText } from '../shift/changeData'
import { useOpenShiftsAdmin, useRefreshOpenShifts, type OpenShiftAdmin } from '../shift/openShiftData'

type Act = { rpc: 'decide_open_shift' | 'cancel_open_shift' | 'close_open_shift'; args: Record<string, unknown>; done: string }

function Row({ o }: { o: OpenShiftAdmin }) {
  const { t } = useTranslation('manager')
  const toast = useToast()
  const dayLabel = useDayLabel()
  const problemText = useProblemText()
  const refresh = useRefreshOpenShifts()
  const [asking, setAsking] = useState<string | null>(null)
  const act = useMutation({
    mutationFn: async (a: Act) => unwrap(await supabase.rpc(a.rpc, a.args)),
    onSuccess: (_, a) => {
      toast(t(a.done))
      setAsking(null)
    },
    onSettled: refresh,
  })
  const bad = act.error ? coverProblemOf(act.error) : null
  return (
    <li className={cx('flex flex-col gap-2 rounded-xl border border-line p-3', o.closed ? 'bg-surface' : 'bg-white')}>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <b>{dayLabel(o.business_date)}</b>
        <ShiftChip shift={o.shift} />
        <TimeRange a={o} />
        <StoreLabel mark={o.store_mark} />
      </span>
      <span className="flex items-center justify-between gap-2 text-sm">
        <b className={o.closed ? 'text-muted' : o.free ? 'text-red-700' : 'text-green-800'}>
          {o.closed ? t('open.closed') : o.free ? t('open.free', { n: o.free }) : `✅ ${t('open.filled')}`}
        </b>
        {(o.free > 0 || o.closed) && (
          <button
            type="button"
            className="min-h-10 px-2 font-bold text-brand underline"
            disabled={act.isPending}
            onClick={() => act.mutate({ rpc: 'close_open_shift', args: { p_open: o.id, p_closed: !o.closed }, done: o.closed ? 'open.reopened' : 'open.closedToast' })}
          >
            {t(o.closed ? 'open.reopen' : 'open.close')}
          </button>
        )}
      </span>
      {o.applications.map((x) => (
        <div key={x.id} className={cx('flex flex-col gap-2 rounded-lg p-2', x.status === 'approved' ? 'bg-green-50' : 'bg-brand-soft')}>
          <span className="flex items-center justify-between gap-2">
            <b>
              {x.status === 'approved' ? '✅' : x.status === 'cancelled' ? '✗' : '🙋'} {x.name}
            </b>
            {x.status === 'approved' && asking !== x.id && (
              <button type="button" className="min-h-10 px-2 text-sm font-bold text-red-700 underline" onClick={() => setAsking(x.id)}>
                {t('open.cancel')}
              </button>
            )}
          </span>
          {x.status !== 'applied' && x.excel && (
            <p className={cx('text-sm', x.excel === 'done' ? 'text-green-800' : x.excel === 'conflict' || x.excel === 'no_column' ? 'font-bold text-red-800' : 'text-muted')}>
              {x.excel === 'done'
                ? `📗 ${t('open.excelDone')}`
                : x.excel === 'conflict' || x.excel === 'no_column'
                  ? `⚠️ ${t(x.status === 'cancelled' ? 'open.excelRemoveByHand' : 'open.excelByHand', { cell: x.cell })}`
                  : `⏳ ${t(x.excel_error === 'busy' ? 'open.excelBusy' : 'open.excelWaiting')}`}
            </p>
          )}
          {x.problem && <p className="text-sm font-bold text-red-800">✗ {problemText(x.problem)}</p>}
          {x.status === 'applied' && (
            <span className="grid grid-cols-2 gap-2">
              <Button
                className="min-h-10 py-1 text-sm"
                disabled={act.isPending || Boolean(x.problem) || o.free === 0}
                onClick={() => act.mutate({ rpc: 'decide_open_shift', args: { p_application: x.id, p_approve: true }, done: 'open.approvedToast' })}
              >
                {t('open.approve')}
              </Button>
              <Button
                variant="secondary"
                className="min-h-10 py-1 text-sm"
                disabled={act.isPending}
                onClick={() => act.mutate({ rpc: 'decide_open_shift', args: { p_application: x.id, p_approve: false }, done: 'open.declinedToast' })}
              >
                {t('open.decline')}
              </Button>
            </span>
          )}
          {asking === x.id && (
            <>
              <p className="text-sm font-bold">{t('open.cancelAsk', { name: x.name })}</p>
              <span className="grid grid-cols-2 gap-2">
                <Button variant="secondary" className="min-h-10 py-1 text-sm" onClick={() => setAsking(null)}>
                  {t('open.keep')}
                </Button>
                <Button
                  variant="danger"
                  className="min-h-10 py-1 text-sm"
                  disabled={act.isPending}
                  onClick={() => act.mutate({ rpc: 'cancel_open_shift', args: { p_application: x.id }, done: 'open.cancelledToast' })}
                >
                  {t('open.cancel')}
                </Button>
              </span>
            </>
          )}
        </div>
      ))}
      {act.error && <ErrorBox message={bad ? problemText(bad) : errorMessage(act.error)} />}
    </li>
  )
}

/** 管理 → 勤怠・代わり → 足りない日: who applied, approve / decline, stop a 募集. */
export function OpenShiftsAdmin() {
  const { t } = useTranslation('manager')
  const list = useOpenShiftsAdmin()
  const [waitingOnly, setWaitingOnly] = useState(false)
  if (list.isLoading) return <Spinner />
  if (list.error) return <ErrorBox message={errorMessage(list.error)} />
  const all = list.data ?? []
  const waiting = all.filter((o) => o.applications.some((x) => x.status === 'applied'))
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t('open.help')}</p>
      <p className="font-bold">{t('open.summary', { free: all.reduce((n, o) => n + o.free, 0), waiting: waiting.reduce((n, o) => n + o.applications.filter((x) => x.status === 'applied').length, 0) })}</p>
      {waiting.length > 0 && (
        <label className="flex min-h-10 items-center gap-2 font-bold">
          <input type="checkbox" className="size-5" checked={waitingOnly} onChange={(e) => setWaitingOnly(e.target.checked)} />
          {t('open.waitingOnly')}
        </label>
      )}
      {all.length === 0 ? (
        <p className="rounded-xl bg-surface p-4 text-center text-muted">{t('open.none')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {(waitingOnly && waiting.length > 0 ? waiting : all).map((o) => (
            <Row key={o.id} o={o} />
          ))}
        </ul>
      )}
    </div>
  )
}

/** Home (managers): applications waiting for a decision. */
export function OpenShiftsHomeCard() {
  const { t } = useTranslation('manager')
  const list = useOpenShiftsAdmin()
  const n = (list.data ?? []).reduce((sum, o) => sum + o.applications.filter((x) => x.status === 'applied').length, 0)
  if (!n) return null
  return (
    <Link to="/manager/attendance?tab=open" className="flex items-center gap-3 rounded-2xl border-2 border-amber-400 bg-amber-50 px-4 py-3 font-bold text-amber-950">
      <span aria-hidden className="text-2xl">
        📢
      </span>
      <span className="flex-1">{t('open.homeCard', { n })}</span>
      <span aria-hidden className="text-xl">
        ›
      </span>
    </Link>
  )
}
