import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { useToast } from '../../components/Toast'
import { Button, Card, Checkbox, ErrorBox, PageTitle, Spinner, TextInput } from '../../components/ui'
import { bandsOverlap, minToTime, mondayOf, timesToBand, type HqBand } from '../../domain/hqDuty'
import { isValidPhone, normalizePhone } from '../../domain/shiftLead'
import { addDays, formatShortDate, formatTokyoTime, tokyoParts } from '../../domain/time'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { ManagerTabs } from '../manager/ManagerTabs'
import { useDayLabel } from '../schedule/style'
import { useHqBands, useHqCalls, useHqContacts, useHqWeek, type HqCell, type HqContact, type HqDay } from './data'

const COLOURS = ['bg-sky-100 text-sky-900', 'bg-emerald-100 text-emerald-900', 'bg-violet-100 text-violet-900', 'bg-amber-100 text-amber-900', 'bg-rose-100 text-rose-900']
const bandLabel = (b: Pick<HqBand, 'start_min' | 'end_min'>) => `${minToTime(b.start_min)}〜${minToTime(b.end_min)}`
const stamp = (iso: string) => `${formatShortDate(tokyoParts(new Date(iso)).date)} ${formatTokyoTime(new Date(iso))}`

function useSaved(onDone: () => void) {
  const { t } = useTranslation('manager')
  const toast = useToast()
  const queryClient = useQueryClient()
  return () => {
    toast(t('hq.saved'))
    void queryClient.invalidateQueries({ queryKey: ['hq'] })
    onDone()
  }
}

function DaySheet({ date, cells, day, people, onClose }: { date: string; cells: HqCell[]; day: HqDay | undefined; people: HqContact[]; onClose: () => void }) {
  const { t } = useTranslation('manager')
  const dayLabel = useDayLabel()
  const [pick, setPick] = useState<Record<string, string | null>>(() => Object.fromEntries(cells.map((c) => [c.band_id, c.contact_id])))
  const [note, setNote] = useState(day?.note ?? '')
  const saved = useSaved(onClose)
  const save = useMutation({
    mutationFn: async (reset: boolean) => unwrap(await supabase.rpc('set_hq_day', { p_date: date, p_cells: reset ? null : pick, p_note: reset ? null : note })),
    onSuccess: saved,
  })
  return (
    <Sheet title={t('hq.dayTitle', { day: dayLabel(date) })} onClose={onClose}>
      {cells.map((c) => (
        <fieldset key={c.band_id}>
          <legend className="mb-1.5 font-bold">{bandLabel(c)}</legend>
          <div className="grid grid-cols-3 gap-2">
            {[...people.map((p) => ({ id: p.id as string | null, name: p.name })), { id: null, name: t('hq.none') }].map((p) => (
              <button
                key={p.id ?? 'none'}
                type="button"
                role="radio"
                aria-checked={pick[c.band_id] === p.id}
                onClick={() => setPick({ ...pick, [c.band_id]: p.id })}
                className={cx('min-h-12 rounded-xl border-[1.5px] px-1 text-[15px] font-bold', pick[c.band_id] === p.id ? 'border-brand bg-brand text-white' : 'border-line bg-white')}
              >
                {p.name}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      <TextInput label={t('hq.note')} value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} />
      <p className="text-sm text-muted">{t('hq.dayOnly')}</p>
      {save.error && <ErrorBox message={errorMessage(save.error)} />}
      <Button disabled={save.isPending} onClick={() => save.mutate(false)}>
        {t('hq.save')}
      </Button>
      {day && (
        <>
          <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate(true)}>
            {t('hq.reset')}
          </Button>
          <p className="text-center text-xs text-muted">{t('hq.changed', { name: day.changed_by, at: stamp(day.updated_at) })}</p>
        </>
      )}
    </Sheet>
  )
}

type BandDraft = { key: string; id?: string; start: string; end: string; days: (string | null)[] }

function WeekSheet({ bands, people, onClose }: { bands: (HqBand & { id: string })[]; people: HqContact[]; onClose: () => void }) {
  const { t } = useTranslation('manager')
  const tc = useTranslation().t
  const blank = (): BandDraft => ({ key: crypto.randomUUID(), start: '', end: '', days: Array<string | null>(7).fill(null) })
  const [list, setList] = useState<BandDraft[]>(() => (bands.length ? bands.map((b) => ({ key: b.id, id: b.id, start: minToTime(b.start_min), end: minToTime(b.end_min), days: b.days })) : [blank()]))
  const saved = useSaved(onClose)
  const parsed = list.map((b) => timesToBand(b.start, b.end))
  const full = parsed.filter((p) => p !== null)
  const overlap = bandsOverlap(full)
  const save = useMutation({
    mutationFn: async () =>
      unwrap(await supabase.rpc('save_hq_week', { p_bands: list.map((b, i) => ({ id: b.id ?? null, ...parsed[i]!, days: b.days.map((d) => (people.some((p) => p.id === d) ? d : null)) })) })),
    onSuccess: saved,
  })
  const set = (key: string, patch: Partial<BandDraft>) => setList(list.map((b) => (b.key === key ? { ...b, ...patch } : b)))
  const select = (value: string, label: string, onChange: (v: string) => void, first?: string) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="min-h-11 w-full rounded-lg border border-slate-400 bg-white px-2 text-base">
      {first && <option value="-">{first}</option>}
      <option value="">{t('hq.none')}</option>
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  )
  return (
    <Sheet title={t('hq.weekly')} onClose={onClose}>
      <p className="text-sm text-muted">{t('hq.weeklyHelp')}</p>
      {list.map((b) => (
        <Card key={b.key} className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-2">
            <TextInput label={t('hq.start')} type="time" value={b.start} onChange={(e) => set(b.key, { start: e.target.value })} />
            <TextInput label={t('hq.end')} type="time" value={b.end} onChange={(e) => set(b.key, { end: e.target.value })} />
          </div>
          {select('-', t('hq.fillAll'), (v) => v !== '-' && set(b.key, { days: Array<string | null>(7).fill(v || null) }), t('hq.fillAll'))}
          {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
            <div key={wd} className="grid grid-cols-[3rem_1fr] items-center gap-2">
              <span className="text-center font-bold">{tc(`wd.${wd}`)}</span>
              {select(b.days[wd] ?? '', tc(`wd.${wd}`), (v) => set(b.key, { days: b.days.map((d, i) => (i === wd ? v || null : d)) }))}
            </div>
          ))}
          <Button variant="danger" onClick={() => setList(list.filter((x) => x.key !== b.key))}>
            {t('hq.removeBand')}
          </Button>
        </Card>
      ))}
      {list.length < 6 && (
        <Button variant="secondary" onClick={() => setList([...list, blank()])}>
          ＋ {t('hq.addBand')}
        </Button>
      )}
      {overlap && <ErrorBox message={t('hq.overlap')} />}
      {save.error && <ErrorBox message={errorMessage(save.error)} />}
      <Button disabled={save.isPending || overlap || full.length !== list.length} onClick={() => save.mutate()}>
        {t('hq.save')}
      </Button>
    </Sheet>
  )
}

function Schedule({ people }: { people: HqContact[] }) {
  const { t } = useTranslation('manager')
  const dayLabel = useDayLabel()
  const today = tokyoParts(new Date()).date
  const [monday, setMonday] = useState(mondayOf(today))
  const [date, setDate] = useState<string | null>(null)
  const [weekly, setWeekly] = useState(false)
  const bands = useHqBands()
  const week = useHqWeek(monday, addDays(monday, 6))
  const error = bands.error ?? week.error
  if (error) return <ErrorBox message={errorMessage(error)} />
  if (!bands.data || !week.data) return <Spinner />
  const active = people.filter((p) => p.active)
  const backup = active.find((p) => p.is_backup)
  const cols = { gridTemplateColumns: `80px repeat(${Math.max(bands.data.length, 1)}, minmax(0, 1fr))` }
  const nav = (d: number, label: string) => (
    <button type="button" onClick={() => setMonday(addDays(monday, d))} className="min-h-11 px-2 font-bold text-brand">
      {label}
    </button>
  )
  return (
    <>
      {active.length === 0 ? (
        <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">{t('hq.firstPeople')}</p>
      ) : (
        <>
          {bands.data.length === 0 ? (
            <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">{t('hq.firstWeek')}</p>
          ) : (
            <>
              <div className="flex items-center justify-between">
                {nav(-7, `‹ ${t('hq.prev')}`)}
                <span className="font-bold">
                  {formatShortDate(monday)}〜{formatShortDate(addDays(monday, 6))}
                </span>
                {nav(7, `${t('hq.nextWeek')} ›`)}
              </div>
              <Card className="overflow-hidden p-0!">
                <div className="grid gap-1.5 border-b border-line px-3 py-2 text-center text-xs font-bold text-muted" style={cols}>
                  <span />
                  {bands.data.map((b) => (
                    <span key={b.id}>{bandLabel(b)}</span>
                  ))}
                </div>
                {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => {
                  const day = week.data.days.find((x) => x.business_date === d)
                  const cells = week.data.cells.filter((c) => c.business_date === d)
                  const gap = cells.some((c) => !c.contact_id)
                  return (
                    <button key={d} type="button" onClick={() => setDate(d)} className={cx('block w-full border-b border-line px-3 py-2 text-left last:border-0', d === today ? 'bg-brand-soft' : 'hover:bg-surface')}>
                      <span className="grid items-center gap-1.5 text-center" style={cols}>
                        <span className="text-left text-sm font-bold">{dayLabel(d)}</span>
                        {cells.map((c) => {
                          const i = active.findIndex((p) => p.id === c.contact_id)
                          return (
                            <span key={c.band_id} className={cx('truncate rounded-lg px-1 py-1.5 font-bold', i < 0 ? 'bg-red-50 text-red-700' : COLOURS[i % COLOURS.length])}>
                              {active[i]?.name ?? t('hq.none')}
                            </span>
                          )
                        })}
                      </span>
                      {day && <span className="mt-1 block text-xs font-bold text-amber-800">✏️ {day.note || t('hq.edited')}</span>}
                      {gap && <span className="mt-1 block text-xs font-bold text-red-700">⚠ {backup ? t('hq.gapBackup', { name: backup.name }) : t('hq.gap')}</span>}
                    </button>
                  )
                })}
              </Card>
            </>
          )}
          <p className={cx('text-sm', backup ? 'text-muted' : 'font-bold text-red-700')}>🌙 {backup ? t('hq.outside', { name: backup.name }) : t('hq.noBackup')}</p>
          <Button variant="secondary" onClick={() => setWeekly(true)}>
            🔁 {t('hq.weeklyEdit')}
          </Button>
        </>
      )}
      {date && <DaySheet date={date} cells={week.data.cells.filter((c) => c.business_date === date)} day={week.data.days.find((x) => x.business_date === date)} people={active} onClose={() => setDate(null)} />}
      {weekly && <WeekSheet bands={bands.data} people={active} onClose={() => setWeekly(false)} />}
    </>
  )
}

const BLANK = { id: null as string | null, name: '', job: '', phone: '', line_ok: false, consent: false, is_backup: false, active: true }

function ContactForm({ c, onClose }: { c: HqContact | null; onClose: () => void }) {
  const { t } = useTranslation('manager')
  const [d, setD] = useState(c ? { ...BLANK, ...c, job: c.job ?? '', phone: c.phone ?? '' } : BLANK)
  const saved = useSaved(onClose)
  const phone = normalizePhone(d.phone)
  const phoneBad = phone !== null && !isValidPhone(phone)
  const needConsent = phone !== null && !d.consent
  const save = useMutation({
    mutationFn: async () =>
      unwrap(
        await supabase.rpc('save_hq_contact', {
          p_id: d.id, p_name: d.name, p_job: d.job, p_phone: phone, p_line_ok: d.line_ok, p_consent: d.consent, p_is_backup: d.is_backup, p_active: d.active,
        }),
      ),
    onSuccess: saved,
  })
  return (
    <Sheet title={c ? t('hq.editPerson', { name: c.name }) : t('hq.addPerson')} onClose={onClose}>
      <TextInput label={t('hq.name')} value={d.name} maxLength={50} onChange={(e) => setD({ ...d, name: e.target.value })} hint={t('hq.nameHint')} />
      <TextInput label={t('hq.job')} value={d.job} maxLength={100} onChange={(e) => setD({ ...d, job: e.target.value })} />
      <TextInput label={t('hq.phone')} type="tel" inputMode="tel" value={d.phone} onChange={(e) => setD({ ...d, phone: e.target.value })} error={phoneBad ? t('hq.phoneBad') : null} />
      <Checkbox checked={d.consent} onChange={(v) => setD({ ...d, consent: v })}>
        {t('hq.consent')}
      </Checkbox>
      <p className="rounded-xl bg-surface p-3 text-sm">{t('hq.consentHint')}</p>
      {needConsent && <p className="text-sm font-bold text-red-700">{t('hq.needConsent')}</p>}
      <Checkbox checked={d.line_ok} onChange={(v) => setD({ ...d, line_ok: v })}>
        {t('hq.lineOk')}
      </Checkbox>
      <Checkbox checked={d.is_backup} onChange={(v) => setD({ ...d, is_backup: v })}>
        {t('hq.isBackup')}
      </Checkbox>
      <Checkbox checked={d.active} onChange={(v) => setD({ ...d, active: v })}>
        {t('hq.active')}
      </Checkbox>
      {save.error && <ErrorBox message={errorMessage(save.error)} />}
      <Button disabled={!d.name.trim() || phoneBad || needConsent || save.isPending} onClick={() => save.mutate()}>
        {t('hq.save')}
      </Button>
      {c && <p className="text-center text-xs text-muted">{t('hq.changed', { name: c.changed_by, at: stamp(c.updated_at) })}</p>}
    </Sheet>
  )
}

function People({ people }: { people: HqContact[] }) {
  const { t } = useTranslation('manager')
  const [edit, setEdit] = useState<HqContact | 'new' | null>(null)
  return (
    <>
      {people.map((p) => (
        <button key={p.id} type="button" onClick={() => setEdit(p)} className={cx('flex items-center justify-between gap-2 rounded-2xl border border-line bg-white p-4 text-left hover:bg-surface', !p.active && 'opacity-60')}>
          <span className="min-w-0">
            <span className="text-[17px] font-bold">{p.name}</span>
            {p.is_backup && <span className="ml-2 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">{t('hq.backup')}</span>}
            {!p.active && <span className="ml-2 text-xs font-bold text-muted">{t('hq.inactive')}</span>}
            <span className="block text-sm text-muted">{[p.job, p.phone ?? t('hq.noPhone'), p.line_ok && 'LINE'].filter(Boolean).join('・')}</span>
          </span>
          <span className="shrink-0 font-bold text-brand">{t('hq.edit')} ›</span>
        </button>
      ))}
      <Button variant="secondary" onClick={() => setEdit('new')}>
        ＋ {t('hq.addPerson')}
      </Button>
      {edit && <ContactForm c={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </>
  )
}

function Calls() {
  const { t } = useTranslation('manager')
  const tc = useTranslation().t
  const q = useHqCalls()
  if (q.error) return <ErrorBox message={errorMessage(q.error)} />
  if (!q.data) return <Spinner />
  if (q.data.length === 0) return <p className="text-muted">{t('hq.noCalls')}</p>
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-white">
      {q.data.map((l) => (
        <li key={l.id} className="px-3 py-2.5">
          {l.method === 'phone' ? '📞' : '💬'} <b>{stamp(l.at)}</b> {l.user_name} → {l.contact_name}
          <span className={cx('block text-sm', l.result === 'no_answer' ? 'font-bold text-red-700' : 'text-muted')}>{l.result ? tc(`hq.result.${l.result}`) : t('hq.noResult')}</span>
        </li>
      ))}
    </ul>
  )
}

/** 本部の担当: schedule, people, calls. For 管理者 (設定) and 金龍本部 accounts (own tab). */
export function HqPage() {
  const { t } = useTranslation('manager')
  const { isManager, profile } = useAuth()
  const [tab, setTab] = useState<'plan' | 'people' | 'calls'>('plan')
  const people = useHqContacts()
  return (
    <div className="flex flex-col gap-3">
      {isManager && <ManagerTabs />}
      <PageTitle title={t('hq.title')} subtitle={t(`hq.sub.${tab}`)} />
      {/* a test account sees and edits its own set only (is_test, migration 20261228000007) */}
      {profile?.is_test_account && <p className="rounded-xl bg-violet-100 p-3 font-bold text-violet-900">{t('users.testBadge')}</p>}
      <div role="tablist" className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200 p-1">
        {(['plan', 'people', 'calls'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cx('min-h-11 rounded-lg px-1 text-[15px] font-bold', tab === k ? 'bg-white text-brand' : 'text-slate-600')}>
            {t(`hq.tab.${k}`)}
          </button>
        ))}
      </div>
      {people.error ? <ErrorBox message={errorMessage(people.error)} /> : !people.data ? <Spinner /> : tab === 'plan' ? <Schedule people={people.data} /> : tab === 'people' ? <People people={people.data} /> : <Calls />}
    </div>
  )
}
