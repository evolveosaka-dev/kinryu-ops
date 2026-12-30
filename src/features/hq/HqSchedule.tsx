import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet } from '../../components/Sheet'
import { Button, Card, ErrorBox, Spinner } from '../../components/ui'
import { backToBack, dutyGaps, dutyTotals, monthRange } from '../../domain/hqDuty'
import { addDays, tokyoParts, weekdayOf } from '../../domain/time'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { hours, useDayLabel } from '../schedule/style'
import { useHqBands, useHqPlan, type HqCell, type HqContact, type HqDay } from './data'
import { DaySheet, WeekSheet } from './HqSheets'
import { bandLabel, useSaved } from './saved'

const COLOURS = ['bg-sky-100 text-sky-900', 'bg-emerald-100 text-emerald-900', 'bg-violet-100 text-violet-900', 'bg-amber-100 text-amber-900', 'bg-rose-100 text-rose-900']
const GAPS_SHOWN = 4
const keyOf = (c: Pick<HqCell, 'business_date' | 'band_id'>) => `${c.business_date}|${c.band_id}`

interface Item {
  date: string
  band: string
  contact: string | null
}

const saveCells = async (items: Item[]) => unwrap(await supabase.rpc('set_hq_cells', { p_items: items }))

/** One empty time: a tap on a person saves at once. */
function GapSheet({ cell, cells, people, onClose }: { cell: HqCell; cells: HqCell[]; people: HqContact[]; onClose: () => void }) {
  const { t } = useTranslation('manager')
  const dayLabel = useDayLabel()
  const saved = useSaved(onClose)
  const save = useMutation({ mutationFn: (contact: string) => saveCells([{ date: cell.business_date, band: cell.band_id, contact }]), onSuccess: saved })
  return (
    <Sheet title={t('hq.gapTitle', { day: dayLabel(cell.business_date), time: bandLabel(cell) })} onClose={onClose}>
      {people.map((p) => {
        const next = backToBack(cells, cell, p.id)
        return (
          <button key={p.id} type="button" disabled={save.isPending} onClick={() => save.mutate(p.id)} className="min-h-14 rounded-xl border-[1.5px] border-line bg-white px-4 py-2 text-left hover:bg-surface">
            <span className="text-[17px] font-bold">{p.name}</span>
            {next.length > 0 && <span className="block text-sm font-bold text-amber-800">⚠ {t('hq.chain', { list: next.map((c) => `${dayLabel(c.business_date)} ${bandLabel(c)}`).join('、') })}</span>}
          </button>
        )
      })}
      {save.error && <ErrorBox message={errorMessage(save.error)} />}
    </Sheet>
  )
}

/** 🧪 the plan was filled in as an example: keep it or delete it */
function SampleCard({ days }: { days: number }) {
  const { t } = useTranslation('manager')
  const [ask, setAsk] = useState<'keep' | 'clear' | null>(null)
  const saved = useSaved(() => setAsk(null))
  const finish = useMutation({ mutationFn: async (keep: boolean) => unwrap(await supabase.rpc('finish_hq_sample', { p_keep: keep })), onSuccess: saved })
  return (
    <div className="flex flex-col gap-2 rounded-xl border-2 border-dashed border-violet-400 bg-violet-50 p-3 text-violet-950">
      <p className="font-bold">{t('hq.sample', { n: days })}</p>
      <p className="text-sm">{t('hq.sampleHelp')}</p>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" onClick={() => setAsk('keep')}>
          {t('hq.sampleKeep')}
        </Button>
        <Button variant="danger" onClick={() => setAsk('clear')}>
          {t('hq.sampleClear')}
        </Button>
      </div>
      {ask && (
        <Sheet title={t(ask === 'keep' ? 'hq.sampleKeep' : 'hq.sampleClear')} onClose={() => setAsk(null)}>
          <p>{t(ask === 'keep' ? 'hq.sampleKeepAsk' : 'hq.sampleClearAsk', { n: days })}</p>
          {finish.error && <ErrorBox message={errorMessage(finish.error)} />}
          <Button variant={ask === 'keep' ? 'primary' : 'danger'} disabled={finish.isPending} onClick={() => finish.mutate(ask === 'keep')}>
            {t(ask === 'keep' ? 'hq.sampleKeep' : 'hq.sampleClear')}
          </Button>
          <Button variant="secondary" onClick={() => setAsk(null)}>
            {t('hq.cancel')}
          </Button>
        </Sheet>
      )}
    </div>
  )
}

/** 予定表: one month of 本部の担当 — calendar or list, one person or everybody, the times without a person, quick input. */
export function HqSchedule({ people }: { people: HqContact[] }) {
  const { t } = useTranslation('manager')
  const tc = useTranslation().t
  const dayLabel = useDayLabel()
  const clock = tokyoParts(new Date())
  const today = clock.date
  const [picked, setOffset] = useState<number | null>(null)
  const [view, setView] = useState<'calendar' | 'list'>('calendar')
  const [person, setPerson] = useState<string | null>(null)
  const [date, setDate] = useState<string | null>(null)
  const [gap, setGap] = useState<HqCell | null>(null)
  const [allGaps, setAllGaps] = useState(false)
  const [weekly, setWeekly] = useState(false)
  // まとめて入力: who + which time, then taps on days; kept here until saved
  const [brush, setBrush] = useState<{ contact: string | null; band: string } | null>(null)
  const [draft, setDraft] = useState<Record<string, Item>>({})
  // nothing planned this month but already for the next one → start there
  const thisMonth = monthRange(today)
  const nextMonth = monthRange(today, 1)
  const firstPlan = useHqPlan(thisMonth.from, thisMonth.to)
  const nextPlan = useHqPlan(nextMonth.from, nextMonth.to)
  const planned = (q: typeof firstPlan) => q.data?.cells.some((c) => c.contact_id) ?? false
  const offset = picked ?? (firstPlan.data && !planned(firstPlan) && planned(nextPlan) ? 1 : 0)
  const { from, to } = monthRange(today, offset)
  const bands = useHqBands()
  const plan = useHqPlan(from, to)
  const stopMany = () => {
    setBrush(null)
    setDraft({})
  }
  const saved = useSaved(stopMany)
  const saveMany = useMutation({ mutationFn: () => saveCells(Object.values(draft)), onSuccess: saved })

  const error = bands.error ?? plan.error
  if (error) return <ErrorBox message={errorMessage(error)} />
  if (!bands.data) return <Spinner />
  const active = people.filter((p) => p.active)
  if (active.length === 0) return <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">{t('hq.firstPeople')}</p>
  const backup = active.find((p) => p.is_backup)
  const weeklyButton = (
    <Button variant="secondary" onClick={() => setWeekly(true)}>
      🔁 {t('hq.weeklyEdit')}
    </Button>
  )
  const weeklySheet = weekly && <WeekSheet bands={bands.data} people={active} onClose={() => setWeekly(false)} />
  if (bands.data.length === 0)
    return (
      <>
        <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">{t('hq.firstWeek')}</p>
        {weeklyButton}
        {weeklySheet}
      </>
    )

  const move = (n: number) => {
    setOffset(offset + n)
    setAllGaps(false)
  }
  const arrow = (n: number, label: string, sign: string) => (
    <button type="button" aria-label={label} disabled={brush !== null} onClick={() => move(n)} className="min-h-11 min-w-11 rounded-lg text-2xl font-bold text-brand disabled:opacity-30">
      {sign}
    </button>
  )
  const colour = (id: string | null) => {
    const i = active.findIndex((p) => p.id === id)
    return i < 0 ? 'bg-red-50 text-red-700 ring-1 ring-red-300 ring-inset' : COLOURS[i % COLOURS.length]
  }
  const nameOf = (id: string | null) => active.find((p) => p.id === id)?.name ?? t('hq.none')

  const cells = plan.data?.cells ?? []
  const byDate = new Map<string, HqCell[]>()
  for (const c of cells) byDate.set(c.business_date, [...(byDate.get(c.business_date) ?? []), c])
  const dayRow = new Map<string, HqDay>((plan.data?.days ?? []).map((d) => [d.business_date, d]))
  const samples = [...dayRow.values()].filter((d) => d.is_sample).length
  const gaps = dutyGaps(cells, { date: today, min: clock.hour * 60 + clock.minute })
  const gapKeys = new Set(gaps.map(keyOf))
  const totals = dutyTotals(cells)
  const dates: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d)
  const mine = person ? cells.filter((c) => c.contact_id === person) : []

  const tapDay = (d: string) => {
    if (!brush) return setDate(d)
    const cell = byDate.get(d)?.find((c) => c.band_id === brush.band)
    if (!cell) return
    const k = keyOf(cell)
    const rest = { ...draft }
    delete rest[k]
    // a second tap takes it back; the person already on duty needs no change
    const same = draft[k] ? draft[k].contact === brush.contact : cell.contact_id === brush.contact
    setDraft(same ? rest : { ...rest, [k]: { date: d, band: brush.band, contact: brush.contact } })
  }
  const pill = (c: HqCell, big: boolean) => {
    const item = draft[keyOf(c)]
    const id = item ? item.contact : c.contact_id
    const dim = brush ? c.band_id !== brush.band : person !== null && id !== person
    const over = !active.some((p) => p.id === id) && !gapKeys.has(keyOf(c)) && !item // empty and already over
    return (
      <span
        key={c.band_id}
        className={cx(
          'block truncate rounded text-center font-bold',
          big ? 'px-1 py-1.5' : 'px-0.5 py-0.5 text-[12px] leading-tight',
          over ? 'bg-slate-100 text-slate-500' : colour(id),
          dim && 'opacity-25',
          item && 'outline-2 outline-brand',
        )}
      >
        {over ? '－' : nameOf(id)}
      </span>
    )
  }
  const chip = (on: boolean) => cx('min-h-11 shrink-0 rounded-full border-[1.5px] px-3 text-[15px] font-bold', on ? 'border-brand bg-brand text-white' : 'border-line bg-white')
  const cols = { gridTemplateColumns: `84px repeat(${bands.data.length}, minmax(0, 1fr))` }

  return (
    <>
      <div className="flex items-center justify-between">
        {arrow(-1, t('hq.prev'), '‹')}
        <p className="text-lg font-bold">{tc('shift:monthLabel', { y: from.slice(0, 4), m: Number(from.slice(5, 7)) })}</p>
        {arrow(1, t('hq.nextWeek'), '›')}
      </div>
      {!plan.data ? (
        <Spinner />
      ) : (
        <>
          {samples > 0 && <SampleCard days={samples} />}

          {!brush &&
            (gaps.length === 0 ? (
              to >= today && <p className="rounded-xl bg-emerald-50 p-3 font-bold text-emerald-900">✅ {t('hq.noGaps')}</p>
            ) : (
              <div className="flex flex-col gap-2 rounded-xl border border-red-300 bg-red-50 p-3">
                <p className="font-bold text-red-800">⚠ {t('hq.gaps', { n: gaps.length })}</p>
                <p className="text-sm">{t('hq.gapsHelp')}</p>
                <div className="grid grid-cols-2 gap-2">
                  {(allGaps ? gaps : gaps.slice(0, GAPS_SHOWN)).map((g) => (
                    <button key={keyOf(g)} type="button" onClick={() => setGap(g)} className="min-h-12 rounded-lg border border-red-300 bg-white px-2 py-1 text-left font-bold">
                      {dayLabel(g.business_date)}
                      <span className="block text-sm text-red-700">＋ {bandLabel(g)}</span>
                    </button>
                  ))}
                </div>
                {!allGaps && gaps.length > GAPS_SHOWN && (
                  <button type="button" onClick={() => setAllGaps(true)} className="min-h-11 font-bold text-brand">
                    {t('hq.gapsAll', { n: gaps.length })}
                  </button>
                )}
              </div>
            ))}

          {brush ? (
            <div className="flex flex-col gap-2 rounded-xl border-2 border-brand bg-brand-soft p-3">
              <p className="font-bold">✏️ {t('hq.many')}</p>
              <p className="text-sm">{t('hq.manyHelp')}</p>
              <div className="flex flex-wrap gap-2">
                {[...active.map((p) => ({ id: p.id as string | null, name: p.name })), { id: null, name: t('hq.none') }].map((p) => (
                  <button key={p.id ?? 'none'} type="button" aria-pressed={brush.contact === p.id} onClick={() => setBrush({ ...brush, contact: p.id })} className={chip(brush.contact === p.id)}>
                    {p.name}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {bands.data.map((b) => (
                  <button key={b.id} type="button" aria-pressed={brush.band === b.id} onClick={() => setBrush({ ...brush, band: b.id })} className={chip(brush.band === b.id)}>
                    {bandLabel(b)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <button type="button" aria-pressed={person === null} onClick={() => setPerson(null)} className={chip(person === null)}>
                  {t('hq.everyone')}
                </button>
                {active.map((p) => (
                  <button key={p.id} type="button" aria-pressed={person === p.id} onClick={() => setPerson(person === p.id ? null : p.id)} className={chip(person === p.id)}>
                    <span aria-hidden className={cx('mr-1 inline-block size-3 rounded-full ring-1 ring-black/20', colour(p.id))} />
                    {p.name} <span className="text-sm font-normal">{t('hq.times', { n: totals.get(p.id)?.count ?? 0 })}</span>
                  </button>
                ))}
              </div>
              <div role="group" className="grid grid-cols-2 gap-1 rounded-xl bg-slate-200 p-1">
                {(['calendar', 'list'] as const).map((k) => (
                  <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} className={cx('min-h-11 rounded-lg font-bold', view === k ? 'bg-white text-brand' : 'text-slate-600')}>
                    {k === 'calendar' ? '📅' : '📋'} {t(`hq.${k}`)}
                  </button>
                ))}
              </div>
            </>
          )}

          {view === 'calendar' || brush ? (
            <Card className="p-1.5!">
              <p className="px-1 pb-1 text-xs text-muted">
                {t('hq.order')}：{bands.data.map(bandLabel).join(' / ')}
              </p>
              <div className="grid grid-cols-7 text-center text-sm font-bold">
                {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
                  <span key={wd} className={wd === 0 ? 'text-red-700' : wd === 6 ? 'text-blue-700' : ''}>
                    {tc(`wd.${wd}`)}
                  </span>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-0.5">
                {Array.from({ length: (weekdayOf(from) + 6) % 7 }, (_, i) => (
                  <span key={i} />
                ))}
                {dates.map((d) => (
                  <button key={d} type="button" aria-label={dayLabel(d)} onClick={() => tapDay(d)} className={cx('flex min-w-0 flex-col gap-0.5 rounded-lg border p-0.5', d === today ? 'border-2 border-brand' : 'border-line', d < today && 'bg-slate-50')}>
                    <span className={cx('text-sm font-bold whitespace-nowrap', weekdayOf(d) === 0 ? 'text-red-700' : weekdayOf(d) === 6 && 'text-blue-700')}>
                      {Number(d.slice(8))}
                      <span className="text-[9px]">{dayRow.get(d)?.is_sample ? '🧪' : dayRow.get(d)?.note ? '📝' : ''}</span>
                    </span>
                    {(byDate.get(d) ?? []).map((c) => pill(c, false))}
                  </button>
                ))}
              </div>
            </Card>
          ) : (
            <Card className="overflow-hidden p-0!">
              <div className="grid gap-1.5 border-b border-line px-3 py-2 text-center text-xs font-bold text-muted" style={cols}>
                <span />
                {bands.data.map((b) => (
                  <span key={b.id}>{bandLabel(b)}</span>
                ))}
              </div>
              {dates.map((d) => {
                const day = dayRow.get(d)
                return (
                  <button key={d} type="button" onClick={() => setDate(d)} className={cx('block w-full border-b border-line px-3 py-1.5 text-left last:border-0', d === today ? 'bg-brand-soft' : 'hover:bg-surface')}>
                    <span className="grid items-center gap-1.5" style={cols}>
                      <span className="text-sm font-bold">
                        {dayLabel(d)}
                        {day?.is_sample && <span className="block text-xs text-violet-800">🧪 {t('hq.sampleDay')}</span>}
                      </span>
                      {(byDate.get(d) ?? []).map((c) => pill(c, true))}
                    </span>
                    {day?.note && <span className="mt-1 block text-xs font-bold text-amber-800">📝 {day.note}</span>}
                  </button>
                )
              })}
            </Card>
          )}

          {person && !brush && (
            <Card className="flex flex-col gap-2">
              <p className="font-bold">{t('hq.monthSum', { name: nameOf(person), n: mine.length, h: hours(totals.get(person)?.min ?? 0) })}</p>
              {mine.length === 0 ? (
                <p className="text-muted">{t('hq.noDuty')}</p>
              ) : (
                <ul className="grid grid-cols-2 gap-x-3">
                  {mine.map((c) => (
                    <li key={keyOf(c)} className={cx('border-b border-line py-1.5 text-sm', c.business_date < today && 'text-muted')}>
                      <b className="block">{dayLabel(c.business_date)}</b>
                      <span className="text-[13px] whitespace-nowrap">{bandLabel(c)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {brush ? (
            <div className="sticky bottom-20 z-10 flex flex-col gap-2 rounded-xl border border-line bg-white p-2 shadow-lg">
              {saveMany.error && <ErrorBox message={errorMessage(saveMany.error)} />}
              <div className="grid grid-cols-[1fr_2fr] gap-2">
                <Button variant="secondary" onClick={stopMany}>
                  {t('hq.cancel')}
                </Button>
                <Button disabled={saveMany.isPending || Object.keys(draft).length === 0} onClick={() => saveMany.mutate()}>
                  {t('hq.saveMany', { n: Object.keys(draft).length })}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <p className={cx('text-sm', backup ? 'text-muted' : 'font-bold text-red-700')}>🌙 {backup ? t('hq.outside', { name: backup.name }) : t('hq.noBackup')}</p>
              <Button onClick={() => setBrush({ contact: person ?? active[0]!.id, band: bands.data[0]!.id })}>✏️ {t('hq.many')}</Button>
              {weeklyButton}
            </>
          )}
        </>
      )}
      {date && plan.data && <DaySheet date={date} cells={byDate.get(date) ?? []} day={dayRow.get(date)} people={active} onClose={() => setDate(null)} />}
      {gap && <GapSheet cell={gap} cells={cells} people={active} onClose={() => setGap(null)} />}
      {weeklySheet}
    </>
  )
}
