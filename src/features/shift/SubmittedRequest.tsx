import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMe } from '../../app/auth'
import { Button, Card, ErrorBox, Spinner } from '../../components/ui'
import { formatDayRanges, formatPeriod, isRequestOpen, monthDates, nextMonth, requestDeadline } from '../../domain/shiftRequest'
import { dayEntries, shortTime, type DayEntry } from '../../domain/shiftWish'
import { formatTokyoTime, tokyoParts, weekdayOf } from '../../domain/time'
import { SHIFTS, type Shift } from '../../domain/types'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap, useHolidays } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useMySchedule, type AssignmentRow } from '../schedule/data'
import { ShiftChip, StoreLabel, TimeRange } from '../schedule/parts'
import { SHIFT_STYLE, useDayLabel } from '../schedule/style'
import type { StoredRequest } from './ShiftRequestPage'

// シフト希望提出 → 提出した希望 (owner, 2026-12-22): the submitted request as a calendar. Once the month's shifts are
// shown to staff, the decided ones are marked ✓ and the other wishes stay as dashed outlines.

const WISH: Record<Shift, string> = {
  early: 'border-transparent bg-amber-200 text-amber-950',
  middle: 'border-transparent bg-violet-200 text-violet-950',
  late: 'border-transparent bg-slate-800 text-white',
}
const FIXED: Record<Shift, string> = {
  early: 'border-transparent bg-amber-400 text-amber-950',
  middle: 'border-transparent bg-violet-600 text-white',
  late: 'border-transparent bg-slate-800 text-white',
}
const OUTLINE = 'border-dashed border-slate-400 bg-white text-slate-600'
const PAID = 'border-transparent bg-sky-200 text-sky-950'
const CELL = 'block w-full overflow-hidden rounded border text-center leading-4 font-bold tracking-tighter whitespace-nowrap'
/** 17:30～ needs smaller letters than 7-17 to fit a 360 px phone */
const cellSize = (text: string) => (text.length > 5 ? 'text-[10px]' : 'text-[11px]')

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
const addMonth = (month: string, n: number) => {
  const d = new Date(`${month}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 10)
}

export function SubmittedRequest({ onEdit }: { onEdit: (month: string) => void }) {
  const me = useMe()
  const { t } = useTranslation('shift')
  const next = nextMonth(tokyoParts(new Date()).date)
  const [picked, setMonth] = useState<string | null>(null)
  const requests = useQuery({
    queryKey: ['shift_request', me.id, 'all'],
    queryFn: async () => unwrap<StoredRequest[]>(await supabase.from('shift_requests').select('*').eq('user_id', me.id).order('month')),
  })
  const schedule = useMySchedule(me.roster_name)
  if (requests.isLoading || (me.roster_name && schedule.isLoading)) return <Spinner />
  if (requests.error) return <ErrorBox message={errorMessage(requests.error)} />

  const all = requests.data ?? []
  const first = all[0]?.month ?? next
  const last = [all.at(-1)?.month ?? next, addMonth(next, 1)].sort().at(-1)!
  // next month when it was sent, otherwise the latest request
  const month = picked ?? (all.some((r) => r.month === next) ? next : (all.at(-1)?.month ?? next))
  const request = all.find((r) => r.month === month) ?? null
  const arrow = (n: number, enabled: boolean, label: string, text: string) => (
    <button
      type="button"
      className="min-h-11 min-w-11 rounded-xl border border-line bg-white text-xl font-bold disabled:opacity-30"
      aria-label={label}
      disabled={!enabled}
      onClick={() => setMonth(addMonth(month, n))}
    >
      {text}
    </button>
  )
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        {arrow(-1, month > first, t('schedule.prevMonth'), '‹')}
        <p className="text-lg font-bold">{t('monthLabel', { y: month.slice(0, 4), m: Number(month.slice(5, 7)) })}</p>
        {arrow(1, month < last, t('schedule.nextMonth'), '›')}
      </div>
      <RequestMonth
        key={month}
        month={month}
        request={request}
        assigned={(schedule.data ?? []).filter((a) => a.business_date.startsWith(month.slice(0, 7)))}
        onEdit={() => onEdit(month)}
      />
    </div>
  )
}

function Legend({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cx('inline-block size-3 rounded-full', className)} />
      {children}
    </span>
  )
}

export function RequestMonth({ month, request, assigned, onEdit }: { month: string; request: StoredRequest | null; assigned: AssignmentRow[]; onEdit: () => void }) {
  const { t } = useTranslation('shift')
  const holidays = useHolidays()
  const dayLabel = useDayLabel()
  const today = tokyoParts(new Date()).date
  const open = isRequestOpen(month, today)
  const [day, setDay] = useState<string | null>(null)

  if (!request)
    return (
      <Card className="flex flex-col gap-3">
        <p className="font-bold">{t('view.none')}</p>
        {open ? <Button onClick={onEdit}>✏️ {t('view.goSubmit')}</Button> : <p className="text-sm text-muted">{t('deadline', { date: md(requestDeadline(month)) })}</p>}
      </Card>
    )

  const dates = monthDates(month)
  const lead = (weekdayOf(dates[0]!) + 6) % 7 // Monday first
  const decided = assigned.length > 0
  const paid = new Set(request.answers.paidLeave === 'want' ? (request.answers.paidLeaveDays ?? []) : [])
  const entries = new Map(dates.map((d) => [d, dayEntries(request.days[d], request.shifts, assigned.filter((a) => a.business_date === d))]))
  const okDays = dates.filter((d) => entries.get(d)!.some((e) => e.wish)).length
  const workDays = new Set(assigned.map((a) => a.business_date)).size
  const count = (s: Shift) => dates.filter((d) => entries.get(d)!.some((e) => e.shift === s && e.wish)).length

  return (
    <>
      <p className="flex flex-wrap justify-between gap-x-3 rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm font-bold text-green-900">
        <span>✓ {t('view.sentAt', { date: `${md(tokyoParts(new Date(request.updated_at)).date)} ${formatTokyoTime(new Date(request.updated_at))}` })}</span>
        <span>{t('view.okDays', { n: okDays })}</span>
      </p>
      {decided && (
        <p className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-bold text-blue-900">
          {t('view.decided', { m: Number(month.slice(5, 7)), month: t('monthLabel', { y: month.slice(0, 4), m: Number(month.slice(5, 7)) }), wish: okDays, work: workDays })}
        </p>
      )}

      <div>
        <div className="mb-1 grid grid-cols-7 gap-0.5 text-center text-xs font-bold text-muted">
          {[1, 2, 3, 4, 5, 6, 0].map((w) => (
            <span key={w} className={cx(w === 0 && 'text-red-700', w === 6 && 'text-blue-700')}>
              {t(`common:wd.${w}`)}
            </span>
          ))}
        </div>
        <ol className="-mx-2 grid grid-cols-7 gap-0.5">
          {Array.from({ length: lead }, (_, i) => (
            <li key={`e${i}`} aria-hidden />
          ))}
          {dates.map((d) => {
            const list = entries.get(d)!
            const wd = weekdayOf(d)
            return (
              <li key={d}>
                <button
                  type="button"
                  aria-pressed={day === d}
                  onClick={() => setDay(day === d ? null : d)}
                  className={cx(
                    'flex h-full min-h-[3.75rem] w-full flex-col items-center gap-0.5 rounded-lg border px-px py-0.5',
                    day === d ? 'border-brand bg-brand-soft ring-2 ring-brand' : list.length || paid.has(d) ? 'border-line bg-white' : 'border-line bg-slate-100',
                  )}
                >
                  <span className="relative text-sm leading-5 font-bold">
                    <span className={cx(wd === 0 || holidays.data?.has(d) ? 'text-red-700' : wd === 6 && 'text-blue-700')}>{Number(d.slice(8, 10))}</span>
                    {list.some((e) => e.fixed) && <span className="absolute left-full pl-0.5 text-xs leading-5 text-green-700">✓</span>}
                  </span>
                  {list.map((e) => {
                    const text = e.fixed ? shortTime(e.fixed) : e.wish!.label
                    return (
                      <span key={e.shift} className={cx(CELL, cellSize(text), e.fixed ? FIXED[e.shift] : decided ? OUTLINE : WISH[e.shift])}>
                        {text}
                      </span>
                    )
                  })}
                  {paid.has(d) && <span className={cx(CELL, 'text-[11px]', PAID)}>{t('paid.short')}</span>}
                </button>
              </li>
            )
          })}
        </ol>
      </div>

      <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm font-bold">
        {SHIFTS.filter((s) => request.shifts.includes(s)).map((s) => (
          <Legend key={s} className={SHIFT_STYLE[s].dot}>
            {t(`common:shift.${s}`)} {t('days.count', { n: count(s) })}
          </Legend>
        ))}
        {paid.size > 0 && (
          <Legend className="bg-sky-300">
            {t('paid.short')} {t('days.count', { n: paid.size })}
          </Legend>
        )}
      </p>
      {decided && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span className="inline-flex items-center gap-1.5">
            <span className={cx('rounded border px-1.5 text-[11px] leading-4 font-bold', FIXED.early)}>7-17</span>
            <span className="font-bold text-green-700">✓</span> {t('view.legendFixed')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className={cx('rounded border px-1.5 text-[11px] leading-4 font-bold', OUTLINE)}>7-17</span>
            {t('view.legendWish')}
          </span>
        </p>
      )}

      {day ? (
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">{dayLabel(day)}</h2>
          {entries.get(day)!.map((e) => (
            <DayLine key={e.shift} entry={e} />
          ))}
          {paid.has(day) && <p className="font-bold text-sky-900">{t('q.paidLeave')}</p>}
          {entries.get(day)!.length === 0 && !paid.has(day) && <p className="text-muted">{t('view.notAvailable')}</p>}
        </Card>
      ) : (
        <p className="text-sm text-muted">{t('view.tapDay')}</p>
      )}

      <Answers request={request} />

      {open ? (
        <Button variant="secondary" onClick={onEdit}>
          ✏️ {t('view.edit', { date: md(requestDeadline(month)) })}
        </Button>
      ) : (
        <p className="text-sm text-muted">{t('closed', { date: md(requestDeadline(month)) })}</p>
      )}
    </>
  )
}

function DayLine({ entry: { shift, wish, fixed } }: { entry: DayEntry<AssignmentRow> }) {
  const { t } = useTranslation('shift')
  return (
    <div className="flex flex-col gap-0.5">
      <p className="flex flex-wrap items-center gap-2">
        <ShiftChip shift={shift} />
        <span className="font-bold tabular-nums">{wish ? wish.range : t('view.notAsked')}</span>
      </p>
      {fixed && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm font-bold text-green-800">
          ✓ {t('view.legendFixed')}
          <TimeRange a={fixed} />
          <StoreLabel mark={fixed.store_mark} />
        </p>
      )}
    </div>
  )
}

function Answers({ request: { answers: a } }: { request: StoredRequest }) {
  const { t } = useTranslation('shift')
  const paidDays = a.paidLeaveDays ?? []
  const rows: [string, string | false | undefined][] = [
    [t('q.message'), a.message],
    [t('q.homeTrip'), a.homeTrip && [t(`opt.homeTrip.${a.homeTrip}`), a.homeTrip !== 'no' && a.homeTripWhen].filter(Boolean).join(' ')],
    [
      t('q.paidLeave'),
      a.paidLeave &&
        [paidDays.length ? `${formatDayRanges(paidDays)}` : t(`opt.paidLeave.${a.paidLeave}`), a.paidLeave === 'want' && a.paidLeaveComment].filter(Boolean).join(' '),
    ],
    [t('q.schoolHoliday'), a.schoolHolidayHas === 'yes' ? formatPeriod(a.schoolHolidayFrom ?? '', a.schoolHolidayTo ?? '') : a.schoolHoliday],
    [t('q.resign'), a.resign && [t(`opt.resign.${a.resign}`), a.resign === 'yes' && a.resignWhen].filter(Boolean).join(' ')],
  ]
  const shown = rows.filter(([, v]) => v)
  if (!shown.length) return null
  return (
    <Card>
      <h2 className="mb-2 font-bold">{t('questionsTitle')}</h2>
      <dl className="flex flex-col gap-2 text-sm">
        {shown.map(([q, v]) => (
          <div key={q}>
            <dt className="text-muted">{q}</dt>
            <dd className="font-bold whitespace-pre-wrap">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}
