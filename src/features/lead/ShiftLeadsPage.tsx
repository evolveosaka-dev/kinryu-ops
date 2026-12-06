import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useMe } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { useToast } from '../../components/Toast'
import { Button, Card, ErrorBox, PageTitle, Spinner } from '../../components/ui'
import { formatRange, STORE_BY_MARK } from '../../domain/schedule'
import { leadCandidates, slotKey, type LeadPerson, type LeadSlot } from '../../domain/shiftLead'
import { addDays, tokyoParts } from '../../domain/time'
import { SHIFTS, type Shift } from '../../domain/types'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import type { Profile } from '../../lib/types'
import { ManagerTabs } from '../manager/ManagerTabs'
import { ShiftChip } from '../schedule/parts'
import { useDayLabel } from '../schedule/style'
import { useSetShiftLead, useShiftLeads } from './data'

interface Row {
  roster_name: string
  business_date: string
  shift: Shift
  store_mark: string
  start_min: number
  end_min: number
}

/** People who may be シフト担当: active, on the shift table, manager / admin or can_lead_shift. */
function useLeadPeople() {
  const me = useMe()
  return useQuery({
    queryKey: ['profiles', 'lead-people'],
    queryFn: async () =>
      unwrap<Pick<Profile, 'roster_name' | 'lead_phone' | 'role' | 'can_lead_shift' | 'is_test_account'>[]>(
        await supabase.from('profiles').select('roster_name, lead_phone, role, can_lead_shift, is_test_account').eq('status', 'active').not('roster_name', 'is', null),
      )
        .filter((p) => (p.can_lead_shift || p.role === 'manager' || p.role === 'admin') && (!p.is_test_account || me.is_test_account))
        .map((p): LeadPerson => ({ roster_name: p.roster_name!, phone: p.lead_phone ?? null })),
  })
}

function useWeekShifts(from: string, to: string) {
  return useQuery({
    queryKey: ['shift_assignments', 'lead-week', from],
    queryFn: async () =>
      unwrap<Row[]>(
        await supabase
          .from('shift_assignments')
          .select('roster_name, business_date, shift, store_mark, start_min, end_min')
          .gte('business_date', from)
          .lte('business_date', to)
          .order('start_min'),
      ),
  })
}

const leadError = (t: (k: string) => string, e: unknown) => {
  const m = errorMessage(e)
  if (m.includes('no_phone')) return t('leads.errNoPhone')
  if (m.includes('not_lead_candidate')) return t('leads.errNotCandidate')
  return m
}

/** 管理 → 設定 → シフト担当: one person per date × shift answers 金龍社 for both stores. */
export function ShiftLeadsPage() {
  const { t } = useTranslation('manager')
  const dayLabel = useDayLabel()
  const toast = useToast()
  const today = tokyoParts(new Date()).date
  // 7 days from today (‹ › move by a week)
  const [start, setStart] = useState(today)
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i))
  const from = dates[0]!
  const to = dates[6]!
  const leads = useShiftLeads(from, to)
  const people = useLeadPeople()
  const shifts = useWeekShifts(from, to)
  const setLead = useSetShiftLead()
  const [open, setOpen] = useState<LeadSlot | null>(null)
  const [filling, setFilling] = useState(false)
  const [fillError, setFillError] = useState<string | null>(null)

  const leadOf = new Map((leads.data ?? []).map((l) => [slotKey(l.business_date, l.shift), l]))
  const rows = shifts.data ?? []
  const list = people.data ?? []
  const phoneOf = new Map(list.map((p) => [p.roster_name, p.phone]))
  const working = (s: LeadSlot, name: string) => rows.some((r) => r.business_date === s.businessDate && r.shift === s.shift && r.roster_name === name)
  const hasShifts = (d: string) => rows.some((r) => r.business_date === d)
  const noPhone = list.filter((p) => !p.phone)

  // empty slots (today on) → the first person working that shift who has a phone
  const suggestions = dates
    .filter((d) => d >= addDays(today, -1) && hasShifts(d))
    .flatMap((d) => SHIFTS.map((shift) => ({ businessDate: d, shift })))
    .filter((s) => !leadOf.has(slotKey(s.businessDate, s.shift)))
    .flatMap((s) => {
      const c = leadCandidates(list, rows, s).find((p) => p.working && p.phone)
      return c ? [{ slot: s, name: c.roster_name }] : []
    })

  const fill = async () => {
    setFilling(true)
    setFillError(null)
    try {
      for (const s of suggestions) await setLead.mutateAsync({ date: s.slot.businessDate, shift: s.slot.shift, name: s.name })
      toast(t('leads.filled', { n: suggestions.length }))
    } catch (e) {
      setFillError(leadError(t, e))
    } finally {
      setFilling(false)
    }
  }

  const loading = leads.isLoading || people.isLoading || shifts.isLoading
  const error = leads.error ?? people.error ?? shifts.error

  return (
    <div className="flex flex-col gap-3">
      <ManagerTabs />
      <PageTitle title={`👑 ${t('leads.title')}`} subtitle={t('leads.subtitle')} />

      <div className="flex items-center justify-between gap-2">
        <button type="button" className="min-h-11 min-w-11 rounded-xl border border-line bg-white text-xl font-bold" aria-label={t('leads.prevWeek')} onClick={() => setStart(addDays(from, -7))}>
          ‹
        </button>
        <p className="font-bold">
          {dayLabel(from)} 〜 {dayLabel(to)}
        </p>
        <button type="button" className="min-h-11 min-w-11 rounded-xl border border-line bg-white text-xl font-bold" aria-label={t('leads.nextWeek')} onClick={() => setStart(addDays(from, 7))}>
          ›
        </button>
      </div>

      {noPhone.length > 0 && (
        <Card className="border-2 border-red-300 text-sm">
          <p className="font-bold text-red-800">📵 {t('leads.noPhoneList', { names: noPhone.map((p) => p.roster_name).join('、') })}</p>
          <p className="mt-1 text-slate-700">
            {t('leads.noPhoneHow')}{' '}
            <Link to="/manager/users" className="font-bold text-brand underline">
              {t('users.title')}
            </Link>
          </p>
        </Card>
      )}
      {!loading && list.length === 0 && <Card className="text-sm">{t('leads.nobodyCan')}</Card>}

      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorBox message={errorMessage(error)} />
      ) : (
        <>
          {suggestions.length > 0 && (
            <Button variant="secondary" disabled={filling} onClick={() => void fill()}>
              ✨ {t('leads.fill', { n: suggestions.length })}
            </Button>
          )}
          {fillError && <ErrorBox message={fillError} />}
          <ul className="flex flex-col gap-2">
            {dates.map((d) => (
              <li key={d}>
                <Card className={cx('flex flex-col gap-1.5 p-3', d === today && 'border-2 border-brand')}>
                  <p className="font-bold">
                    {dayLabel(d)}
                    {!hasShifts(d) && <span className="ml-2 text-xs font-normal text-muted">{t('leads.noShiftTable')}</span>}
                  </p>
                  {SHIFTS.map((shift) => {
                    const s = { businessDate: d, shift }
                    const l = leadOf.get(slotKey(d, shift))
                    return (
                      <button
                        key={shift}
                        type="button"
                        onClick={() => setOpen(s)}
                        className="flex min-h-11 items-center gap-2 rounded-lg border border-line bg-white px-2 text-left hover:bg-surface"
                      >
                        <ShiftChip shift={shift} />
                        {l ? (
                          <span className="flex flex-1 flex-wrap items-center gap-x-2">
                            <span className="font-bold">👑 {l.roster_name}</span>
                            {!working(s, l.roster_name) && <span className="text-xs font-bold text-amber-800">⚠ {t('leads.offShift')}</span>}
                            {!phoneOf.get(l.roster_name) && <span className="text-xs font-bold text-red-700">📵 {t('leads.noPhone')}</span>}
                          </span>
                        ) : (
                          <span className={cx('flex-1 font-bold', hasShifts(d) && d >= addDays(today, -1) ? 'text-red-700' : 'text-muted')}>{t('leads.unset')}</span>
                        )}
                        <span aria-hidden className="text-slate-500">
                          ›
                        </span>
                      </button>
                    )
                  })}
                </Card>
              </li>
            ))}
          </ul>
        </>
      )}

      {open && (
        <LeadSheet
          slot={open}
          current={leadOf.get(slotKey(open.businessDate, open.shift))?.roster_name ?? null}
          people={list}
          rows={rows}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}

function LeadSheet({ slot, current, people, rows, onClose }: { slot: LeadSlot; current: string | null; people: LeadPerson[]; rows: Row[]; onClose: () => void }) {
  const { t } = useTranslation('manager')
  const { t: tc } = useTranslation()
  const dayLabel = useDayLabel()
  const toast = useToast()
  const setLead = useSetShiftLead()
  const candidates = leadCandidates(people, rows, slot)
  const shiftsOf = (name: string) => rows.filter((r) => r.roster_name === name && r.business_date === slot.businessDate && r.shift === slot.shift)

  const choose = (name: string | null) =>
    setLead.mutate(
      { date: slot.businessDate, shift: slot.shift, name },
      {
        onSuccess: () => {
          toast(t('leads.saved'))
          onClose()
        },
      },
    )

  return (
    <Sheet title={`${dayLabel(slot.businessDate)} ${tc(`shift.${slot.shift}`)}・${t('leads.title')}`} onClose={onClose}>
      <p className="text-sm text-slate-700">{t('leads.sheetHint')}</p>
      {setLead.error && <ErrorBox message={leadError(t, setLead.error)} />}
      <ul className="flex flex-col gap-2">
        {candidates.map((c, i) => (
          <li key={c.roster_name}>
            {i === 0 && c.working && <p className="mb-1 text-xs font-bold text-green-800">🟢 {t('leads.working')}</p>}
            {!c.working && (i === 0 || candidates[i - 1]!.working) && <p className="mb-1 text-xs font-bold text-muted">{t('leads.others')}</p>}
            <button
              type="button"
              disabled={!c.phone || setLead.isPending}
              onClick={() => choose(c.roster_name)}
              className={cx(
                'flex min-h-13 w-full flex-col items-start rounded-xl border-[1.5px] px-3 py-2 text-left disabled:opacity-50',
                c.roster_name === current ? 'border-brand bg-brand-soft' : 'border-line bg-white hover:bg-surface',
              )}
            >
              <span className="flex w-full items-center justify-between gap-2 font-bold">
                <span>
                  {c.roster_name === current && '✓ '}
                  {c.roster_name}
                </span>
                <span className={cx('text-sm', c.phone ? 'text-slate-700' : 'text-red-700')}>{c.phone ?? `📵 ${t('leads.noPhone')}`}</span>
              </span>
              {shiftsOf(c.roster_name).map((r) => (
                <span key={`${r.store_mark}${r.start_min}`} className="text-sm text-slate-700">
                  {STORE_BY_MARK[r.store_mark]?.ja ?? r.store_mark} {formatRange(r)}
                </span>
              ))}
            </button>
          </li>
        ))}
      </ul>
      {current && (
        <Button variant="secondary" disabled={setLead.isPending} onClick={() => choose(null)}>
          {t('leads.clear')}
        </Button>
      )}
    </Sheet>
  )
}
