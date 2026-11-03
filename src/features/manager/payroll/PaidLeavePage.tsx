import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet } from '../../../components/Sheet'
import { Button, Card, ErrorBox, PageTitle, Spinner } from '../../../components/ui'
import { lastThreeMonths, leaveTotals, paidLeaveRows, personName, ratesFor, type DatedRates, type KotBalance, type KotEmployee, type KotMonth, type LeaveRow, type PayActual } from '../../../domain/paidLeave'
import { yen } from '../../../domain/sales'
import { cx } from '../../../lib/cx'
import { errorMessage } from '../../../lib/format'
import { supabase } from '../../../lib/supabase'
import { exportXlsx, jstDateTime } from '../data'
import { ManagerTabs } from '../ManagerTabs'
import { useIsPayrollAdmin } from './data'
import { KotLinksCard } from './KotLinks'

// 有給: KING OF TIME balances (kot-sync, nightly) + an estimate of their value (domain/paidLeave.ts). System Admin only.

/** Current month in Tokyo, YYYY-MM. */
function tokyoMonth(): string {
  const j = new Date(Date.now() + 9 * 3600_000)
  return `${j.getUTCFullYear()}-${String(j.getUTCMonth() + 1).padStart(2, '0')}`
}

const h = (min: number) => `${Math.round((min / 60) * 100) / 100}h`
const d1 = (n: number | null) => (n === null ? '—' : String(Math.round(n * 10) / 10))

function usePaidLeaveData(enabled: boolean, months: string[]) {
  return useQuery({
    queryKey: ['payroll', 'paid-leave', months[0]],
    enabled,
    queryFn: async () => {
      const [emps, mon, bal, rates, links, actuals] = await Promise.all([
        supabase.from('kot_employees').select('key, code, last_name, first_name, type_code, type_name, hired_date, resignation_date, synced_at, hidden_at, hidden_note').order('code'),
        supabase.from('kot_monthly').select('employee_key, month, working_days, total_work_min, night_min, paid_leave_days').in('month', months),
        supabase.from('kot_leave_balances').select('employee_key, as_of, code, days').eq('code', 1),
        supabase.from('payroll_rates').select('normal, night, valid_from').order('valid_from'),
        supabase.from('kot_links').select('roster_name, kot_code'),
        supabase.from('pay_actuals').select('kot_code, month, amount, source').in('month', months),
      ])
      for (const r of [emps, mon, bal, rates, links, actuals]) if (r.error) throw new Error(r.error.message)
      const all = (emps.data ?? []) as (KotEmployee & { synced_at: string; hidden_at: string | null; hidden_note: string | null })[]
      const e = all.filter((x) => !x.hidden_at)
      return {
        emps: e,
        hidden: all.filter((x) => x.hidden_at),
        months: (mon.data ?? []) as KotMonth[],
        balances: (bal.data ?? []) as KotBalance[],
        rates: (rates.data ?? []) as DatedRates[],
        actuals: (actuals.data ?? []) as PayActual[],
        roster: new Map(((links.data ?? []) as { roster_name: string; kot_code: string }[]).map((l) => [l.kot_code, l.roster_name])),
        syncedAt: e.reduce<string | null>((m, x) => (!m || x.synced_at > m ? x.synced_at : m), null),
      }
    },
  })
}

/** Some month's pay comes from the 給与計算 workbook: this person is not paid through KOT 給与. */
const outsideKot = (r: LeaveRow) => r.months.some((m) => m.source === 'o365')

/** 正社員: days, hours, night hours and 有休 per month (no pay data in KOT, so no value). */
function FulltimeCard({ rows, roster, onOpen }: { rows: LeaveRow[]; roster: Map<string, string> | undefined; onOpen: (key: string) => void }) {
  const { t } = useTranslation('manager')
  const ym = (month: string) => t('paidLeave.m', { m: Number(month.slice(5, 7)) })
  return (
    <section className="flex flex-col gap-2 rounded-xl bg-white p-3 ring-1 ring-line">
      <h2 className="font-bold">👔 {t('paidLeave.ftTitle', { n: rows.length })}</h2>
      <p className="text-xs text-muted">{t('paidLeave.ftHint')}</p>
      {rows.map((r) => (
        <button key={r.emp.key} type="button" onClick={() => onOpen(r.emp.key)} className="rounded-lg border border-line p-2 text-left">
          <span className="flex items-baseline justify-between gap-2">
            <span>
              <b>{r.name}</b>
              {roster?.get(r.emp.code) && <span className="ml-1 text-sm">（{roster.get(r.emp.code)}）</span>}
              <span className="ml-1 text-xs text-muted">{r.emp.code}</span>
            </span>
            <b className="shrink-0 tabular-nums">{t('paidLeave.left', { n: d1(r.balance) })} ›</b>
          </span>
          <table className="mt-1 w-full text-right text-sm tabular-nums">
            <thead className="text-xs text-muted">
              <tr>
                <th className="text-left">{t('paidLeave.col.month')}</th>
                <th>{t('paidLeave.col.days')}</th>
                <th>{t('paidLeave.col.hours')}</th>
                <th>{t('paidLeave.col.night')}</th>
                <th>{t('paidLeave.col.paidUsed')}</th>
              </tr>
            </thead>
            <tbody>
              {r.months.map((m) => (
                <tr key={m.month} className="border-t border-line">
                  <td className="text-left">{ym(m.month)}</td>
                  <td>{d1(m.workDays)}</td>
                  <td>{h(m.workMin)}</td>
                  <td>{h(m.nightMin)}</td>
                  <td>{d1(m.paidLeaveDays)}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-line font-bold">
                <td className="text-left">{t('paidLeave.col.total')}</td>
                <td>{d1(r.workDays)}</td>
                <td>{h(r.months.reduce((s, m) => s + m.workMin, 0))}</td>
                <td>{h(r.months.reduce((s, m) => s + m.nightMin, 0))}</td>
                <td>{d1(r.months.reduce((s, m) => s + m.paidLeaveDays, 0))}</td>
              </tr>
            </tbody>
          </table>
          <span className="mt-1 block text-xs text-muted">{t('paidLeave.balanceAt', { n: d1(r.balance), date: r.asOf ?? '—' })}</span>
        </button>
      ))}
    </section>
  )
}

function Row({ r, roster, onOpen }: { r: LeaveRow; roster?: string; onOpen: () => void }) {
  const { t } = useTranslation('manager')
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex min-h-12 w-full items-center justify-between gap-2 rounded-xl bg-white px-3 py-1 text-left ring-1 ring-line">
        <span className="min-w-0">
          <b>{r.name}</b>
          {roster ? <span className="ml-1 text-sm">（{roster}）</span> : <span className="ml-1 text-xs text-amber-800">{t('paidLeave.noRoster')}</span>}{' '}
          <span className="text-xs text-muted">{r.emp.type_name}</span>
          <span className="block text-xs text-muted tabular-nums">
            {r.emp.code} · {t('paidLeave.rowDays', { days: r.months.map((m) => m.workDays).join(' / ') })}
          </span>
          {outsideKot(r) && <span className="block text-xs font-bold text-amber-800">📄 {t('paidLeave.outsideKot')}</span>}
        </span>
        <span className="shrink-0 text-right tabular-nums">
          <b>{t('paidLeave.left', { n: d1(r.balance) })}</b>
          <span className="block text-xs">{r.fulltime ? t('paidLeave.daysOnly') : r.value !== null ? yen(r.value) : '—'} ›</span>
        </span>
      </button>
    </li>
  )
}

/** Hide / show again a KOT person (left and 有給 settled). */
function useHide() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ key, hide, note }: { key: string; hide: boolean; note?: string }) => {
      const { error } = await supabase
        .from('kot_employees')
        .update(hide ? { hidden_at: new Date().toISOString(), hidden_note: note ?? null } : { hidden_at: null, hidden_note: null })
        .eq('key', key)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  })
}

function Detail({ r, onClose }: { r: LeaveRow; onClose: () => void }) {
  const { t } = useTranslation('manager')
  const hide = useHide()
  const ym = (month: string) => t('paidLeave.m', { m: Number(month.slice(5, 7)) })
  const dd = (n: number | string) => t('paidLeave.d', { n })
  return (
    <Sheet title={`${r.name}（${r.emp.code}）`} onClose={onClose}>
      <div className="flex flex-col gap-3 text-sm">
        {r.check && <p className="rounded-lg bg-amber-50 p-2 font-bold text-amber-900">⚠️ {t(`paidLeave.check.${r.check}`, { date: r.emp.resignation_date ?? '' })}</p>}
        <p>
          {r.emp.type_name} · {t('paidLeave.hired', { date: r.emp.hired_date ?? '—' })}
          <br />
          {t('paidLeave.balanceAt', { n: d1(r.balance), date: r.asOf ?? '—' })}
        </p>
        <table className="w-full text-right tabular-nums">
          <thead className="text-xs text-muted">
            <tr>
              <th className="text-left">{t('paidLeave.col.month')}</th>
              <th>{t('paidLeave.col.days')}</th>
              <th>{t('paidLeave.col.hours')}</th>
              <th>{t('paidLeave.col.night')}</th>
              <th>{t('paidLeave.col.wage')}</th>
            </tr>
          </thead>
          <tbody>
            {r.months.map((m) => (
              <tr key={m.month} className="border-t border-line">
                <td className="text-left">
                  {ym(m.month)} <span className="text-xs text-muted">({dd(m.calendarDays)})</span>
                </td>
                <td>{d1(m.workDays)}</td>
                <td>{h(m.workMin)}</td>
                <td>{h(m.nightMin)}</td>
                <td>
                  {r.fulltime ? '—' : yen(Math.round(m.wage))}
                  {!r.fulltime && <span className="block text-[11px] text-muted">{t(`paidLeave.src.${m.source}`, { normal: m.rates ? yen(m.rates.normal) : '', night: m.rates ? yen(m.rates.night) : '' })}</span>}
                </td>
              </tr>
            ))}
            <tr className="border-t-2 border-line font-bold">
              <td className="text-left">{t('paidLeave.col.total')}</td>
              <td>{d1(r.workDays)}</td>
              <td>{h(r.months.reduce((s, m) => s + m.workMin, 0))}</td>
              <td>{h(r.months.reduce((s, m) => s + m.nightMin, 0))}</td>
              <td>{r.fulltime ? '—' : yen(Math.round(r.wageSum))}</td>
            </tr>
          </tbody>
        </table>
        {outsideKot(r) && <p className="rounded-lg bg-amber-50 p-2 font-bold text-amber-900">📄 {t('paidLeave.outsideKotNote')}</p>}
        {r.fulltime ? (
          <p className="rounded-lg bg-slate-100 p-2">{t('paidLeave.fulltimeNote')}</p>
        ) : r.dayValue === null ? (
          <p className="rounded-lg bg-slate-100 p-2">{t('paidLeave.noValue')}</p>
        ) : (
          <div className="rounded-lg bg-sky-50 p-2 text-sky-950 tabular-nums">
            <p>A = {yen(Math.round(r.wageSum))} ÷ {dd(r.calendarDays)} = {yen(Math.floor(r.a!))}</p>
            <p>B = {yen(Math.round(r.wageSum))} ÷ {dd(d1(r.workDays))} × 60% = {yen(Math.floor(r.b!))}</p>
            <p className="font-bold">
              {t('paidLeave.dayValue')} = max(A, B) = {yen(r.dayValue)}（{r.a! >= r.b! ? 'A' : 'B'}）
            </p>
            <p className="font-bold">
              {t('paidLeave.value')} = {dd(d1(r.balance))} × {yen(r.dayValue)} = {yen(r.value ?? 0)}
            </p>
          </div>
        )}
        <p className="text-xs text-muted">{t('paidLeave.source')}</p>
        {hide.error && <ErrorBox message={errorMessage(hide.error)} />}
        <Button
          variant="secondary"
          disabled={hide.isPending}
          onClick={() => window.confirm(t('paidLeave.hideConfirm', { name: r.name })) && hide.mutate({ key: r.emp.key, hide: true, note: t('paidLeave.hiddenNote') }, { onSuccess: onClose })}
        >
          🙈 {t('paidLeave.hide')}
        </Button>
      </div>
    </Sheet>
  )
}

export function PaidLeavePage() {
  const { t } = useTranslation('manager')
  const queryClient = useQueryClient()
  const allowed = useIsPayrollAdmin()
  const ref = tokyoMonth()
  const span = useMemo(() => lastThreeMonths(ref), [ref])
  const linkMonths = useMemo(() => [span[1]!, span[2]!, `${ref}-01`], [span, ref])
  const ym = (month: string) => t('paidLeave.m', { m: Number(month.slice(5, 7)) })
  const q = usePaidLeaveData(allowed, span)
  const [open, setOpen] = useState<string | null>(null)
  const unhide = useHide()
  const sync = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke<{ employees: number; monthly: number; balances: number }>('kot-sync', { body: {} })
      if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? error.message)
      return data
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['payroll', 'paid-leave'] }),
  })

  const rows = useMemo(() => (q.data ? paidLeaveRows(q.data.emps, q.data.months, q.data.balances, q.data.rates, ref, q.data.actuals) : []), [q.data, ref])
  // パート・アルバイト in the totals; 正社員 in their own card (days, hours, 有休 only)
  const totals = leaveTotals(rows.filter((r) => !r.fulltime))
  const curRates = q.data ? ratesFor(q.data.rates, span[2]!) : null
  const ok = rows.filter((r) => !r.check && !r.fulltime).sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
  const fulltime = rows.filter((r) => !r.check && r.fulltime)
  const check = rows.filter((r) => r.check)
  const outside = ok.filter(outsideKot)

  if (!allowed)
    return (
      <div className="flex flex-col gap-3">
        <ManagerTabs />
        <ErrorBox message={t('payroll.noAccess')} />
      </div>
    )

  const exportExcel = () => {
    const head = [t('paidLeave.x.code'), t('paidLeave.x.name'), t('paidLeave.x.type'), t('paidLeave.x.group'), ...span.map((m) => `${ym(m)} ${t('paidLeave.col.days')}`), t('paidLeave.x.wage3'), 'A', 'B', t('paidLeave.dayValue'), t('paidLeave.x.balance'), t('paidLeave.value'), t('paidLeave.x.source')]
    const body = [...ok, ...fulltime, ...check].map((r) => [
      r.emp.code,
      r.name,
      r.emp.type_name ?? '',
      r.check ? t(`paidLeave.x.${r.check}`) : '',
      ...span.map((mo) => r.months.find((u) => u.month === mo)?.workDays ?? null),
      r.fulltime ? null : Math.round(r.wageSum),
      r.a === null ? null : Math.floor(r.a),
      r.b === null ? null : Math.floor(r.b),
      r.dayValue,
      r.balance,
      r.value,
      r.fulltime ? '' : r.months.map((u) => `${ym(u.month)}:${t(`paidLeave.src.${u.source}`, { normal: u.rates?.normal ?? '', night: u.rates?.night ?? '' })}`).join(' / '),
    ])
    void exportXlsx(`有給_${ref}.xlsx`, [{ name: '有給', rows: [head, ...body] }])
  }

  const detail = open ? rows.find((r) => r.emp.key === open) : null
  return (
    <div className="flex flex-col gap-3">
      <ManagerTabs />
      <PageTitle title={`🏖️ ${t('paidLeave.title')}`} subtitle={t('paidLeave.subtitle', { from: ym(span[0]!), to: ym(span[2]!) })} />
      {q.isLoading && <Spinner />}
      {q.error && <ErrorBox message={errorMessage(q.error)} />}
      <div className="flex items-center justify-between gap-2 text-sm text-muted">
        <span>{t('paidLeave.synced', { at: q.data?.syncedAt ? jstDateTime(q.data.syncedAt).slice(5) : '—' })}</span>
        <Button variant="secondary" className="min-h-10 px-3 text-sm" disabled={sync.isPending} onClick={() => sync.mutate()}>
          🔄 {sync.isPending ? t('paidLeave.syncing') : t('paidLeave.syncNow')}
        </Button>
      </div>
      {sync.error && <ErrorBox message={errorMessage(sync.error)} />}
      {q.data && rows.length === 0 && <ErrorBox message={t('paidLeave.noData')} />}
      {rows.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Card className="p-2">
              <p className="text-xs text-muted">{t('paidLeave.people')}</p>
              <b className="text-lg">{totals.people}</b>
            </Card>
            <Card className="p-2">
              <p className="text-xs text-muted">{t('paidLeave.days')}</p>
              <b className="text-lg">{d1(totals.days)}</b>
            </Card>
            <Card className="p-2">
              <p className="text-xs text-muted">{t('paidLeave.estimate')}</p>
              <b className="text-lg">{yen(totals.value)}</b>
            </Card>
          </div>
          {outside.length > 0 && (
            <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
              📄 {t('paidLeave.outsideKotSummary', { n: outside.length, names: outside.map((r) => q.data?.roster.get(r.emp.code) ?? r.name).join('、') })}
            </p>
          )}
          <details className="rounded-xl bg-sky-50 p-3 text-sm text-sky-950">
            <summary className="cursor-pointer font-bold">📐 {t('paidLeave.howTitle')}</summary>
            <p className="mt-2 whitespace-pre-line">{t('paidLeave.how', { normal: curRates ? yen(curRates.normal) : '—', night: curRates ? yen(curRates.night) : '—' })}</p>
          </details>
          <ul className="flex flex-col gap-1">
            {ok.map((r) => (
              <Row key={r.emp.key} r={r} roster={q.data?.roster.get(r.emp.code)} onOpen={() => setOpen(r.emp.key)} />
            ))}
          </ul>
          {fulltime.length > 0 && <FulltimeCard rows={fulltime} roster={q.data?.roster} onOpen={setOpen} />}
          {check.length > 0 && (
            <section className={cx('flex flex-col gap-2 rounded-xl p-3 ring-2 ring-amber-300')}>
              <h2 className="font-bold">⚠️ {t('paidLeave.checkTitle', { n: check.length, days: d1(totals.checkDays) })}</h2>
              <p className="text-xs text-muted">{t('paidLeave.checkHint')}</p>
              <ul className="flex flex-col gap-1">
                {check.map((r) => (
                  <Row key={r.emp.key} r={r} roster={q.data?.roster.get(r.emp.code)} onOpen={() => setOpen(r.emp.key)} />
                ))}
              </ul>
            </section>
          )}
          <Button variant="secondary" onClick={exportExcel}>
            📥 {t('paidLeave.export')}
          </Button>
        </>
      )}
      {(q.data?.hidden.length ?? 0) > 0 && (
        <details className="rounded-xl bg-white ring-1 ring-line">
          <summary className="cursor-pointer p-3 text-sm font-bold">🙈 {t('paidLeave.hiddenTitle', { n: q.data!.hidden.length })}</summary>
          <ul className="flex flex-col gap-1 p-3 pt-0 text-sm">
            {q.data!.hidden.map((e) => (
              <li key={e.key} className="flex items-center justify-between gap-2 border-b border-line py-1 last:border-0">
                <span className="min-w-0">
                  {e.code} {personName(e)}
                  <span className="block text-xs text-muted">
                    {e.hidden_note ?? ''} · {jstDateTime(e.hidden_at).slice(0, 10)}
                  </span>
                </span>
                <button type="button" disabled={unhide.isPending} className="shrink-0 font-bold text-brand underline" onClick={() => unhide.mutate({ key: e.key, hide: false })}>
                  {t('paidLeave.unhide')}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {rows.length > 0 && <KotLinksCard months={linkMonths} />}
      {detail && <Detail r={detail} onClose={() => setOpen(null)} />}
    </div>
  )
}
