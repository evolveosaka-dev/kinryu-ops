import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet } from '../../components/Sheet'
import { Button, Card, ErrorBox, TextInput } from '../../components/ui'
import { bandsOverlap, minToTime, timesToBand, type HqBand } from '../../domain/hqDuty'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useDayLabel } from '../schedule/style'
import type { HqCell, HqContact, HqDay } from './data'
import { bandLabel, stamp, useSaved } from './saved'

export function DaySheet({ date, cells, day, people, onClose }: { date: string; cells: HqCell[]; day: HqDay | undefined; people: HqContact[]; onClose: () => void }) {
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

export function WeekSheet({ bands, people, onClose }: { bands: (HqBand & { id: string })[]; people: HqContact[]; onClose: () => void }) {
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
