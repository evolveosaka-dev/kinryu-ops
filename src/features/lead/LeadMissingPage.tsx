import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useAuth } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { Card, ErrorBox, Spinner } from '../../components/ui'
import { STORE_BY_MARK } from '../../domain/schedule'
import { leadSlotAt, slotRank, slotsBetween, type LeadSlot } from '../../domain/shiftLead'
import { hm, LEAD_STORES, minuteNow, SHIFT_WINDOW, shiftDuty, type LeadRole, type ShiftDuty } from '../../domain/storeLeads'
import { addDays } from '../../domain/time'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useDayLabel } from '../schedule/style'
import { useStoreLeads } from './data'
import { ChiefText, StoreText } from './LeadParts'
import { useLeadEntries } from './LeadRoleControl'

interface Worker {
  roster_name: string
  store_mark: string
  start_min: number
  end_min: number
}
interface Account {
  id: string
  display_name: string
  full_name: string | null
  roster_name: string | null
  role: string
}

const joined = <T,>(items: T[], render: (x: T) => React.ReactNode) =>
  items.map((x, i) => (
    <span key={i}>
      {i > 0 && ' → '}
      {render(x)}
    </span>
  ))

function useSlotWorkers(date: string, shift: string) {
  return useQuery({
    queryKey: ['shift_assignments', 'lead-pick', date, shift],
    queryFn: async () =>
      unwrap<Worker[]>(
        await supabase.from('shift_assignments').select('roster_name, store_mark, start_min, end_min').eq('business_date', date).eq('shift', shift).order('start_min'),
      ),
  })
}

function useAccounts() {
  return useQuery({
    queryKey: ['profiles', 'lead-pick-accounts'],
    staleTime: 5 * 60 * 1000,
    queryFn: async () => unwrap<Account[]>(await supabase.rpc('lead_pick_accounts')),
  })
}

function useSetOverride() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (a: { date: string; shift: string; role: LeadRole; store: string | null; name: string | null; profile: string | null }) =>
      unwrap(
        await supabase.rpc('set_lead_override', { p_date: a.date, p_shift: a.shift, p_role: a.role, p_store: a.store, p_name: a.name, p_profile: a.profile }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['store_leads'] }),
  })
}

function StoreButtons({ onPick, disabled, prefer, blocked }: { onPick: (store: string) => void; disabled: boolean; prefer: string | null; blocked: string | null }) {
  return (
    <span className="flex gap-1.5">
      {LEAD_STORES.filter((m) => m !== blocked).map((m) => (
        <button
          key={m}
          type="button"
          disabled={disabled}
          onClick={() => onPick(m)}
          className={cx('min-h-10 rounded-lg border-[1.5px] px-2.5 text-sm font-bold', m === prefer ? 'border-brand bg-brand text-white' : 'border-brand bg-white text-brand-dark')}
        >
          {STORE_BY_MARK[m]?.short}
        </button>
      ))}
    </span>
  )
}

/** Choose the 責任者 (both stores) or the サブ責任者 for one date × shift. */
export function PickSheet({ slot, role, duty, onClose }: { slot: LeadSlot; role: LeadRole; duty: ShiftDuty; onClose: () => void }) {
  const { t } = useTranslation()
  const dayLabel = useDayLabel()
  const workers = useSlotWorkers(slot.businessDate, slot.shift)
  const accounts = useAccounts()
  const leads = useLeadEntries()
  const set = useSetOverride()
  const [more, setMore] = useState(false)
  const rank = new Map((leads.data ?? []).filter((l) => l.lead_role).map((l) => [l.name, l]))
  // サブ: the store without its own person (or not the 責任者's store); 責任者: the store that is 不在
  const chiefStores = [...new Set(duty.chief.map((c) => c.store))]
  const chiefStore = chiefStores.length === 1 ? (chiefStores[0] ?? null) : null
  // a サブ責任者 runs the store where the 責任者 is not: people at the 責任者's store cannot take it
  const blocked = role === 'sub' ? chiefStore : null
  const gap = LEAD_STORES.find((m) => (duty.stores[m] ?? []).some((s) => !s.name)) ?? null
  const prefer = role === 'sub' ? (LEAD_STORES.find((m) => m !== chiefStore && m === gap) ?? LEAD_STORES.find((m) => m !== chiefStore) ?? null) : gap
  const pick = (store: string, name: string | null, profile: string | null) =>
    set.mutate({ date: slot.businessDate, shift: slot.shift, role, store, name, profile }, { onSuccess: onClose })
  const order = (w: Worker) => {
    const l = rank.get(w.roster_name)
    return (l?.lead_role === 'chief' ? 0 : l?.lead_role === 'sub' ? 100 : 1000) + (l?.lead_rank ?? 99)
  }
  const list = [...(workers.data ?? [])].filter((w) => w.store_mark !== blocked).sort((a, b) => order(a) - order(b) || a.start_min - b.start_min)
  const working = new Set(list.map((w) => w.roster_name))
  const accs = (accounts.data ?? []).filter((a) => !a.roster_name || !working.has(a.roster_name))
  const managers = accs.filter((a) => a.role === 'manager' || a.role === 'admin')
  const others = accs.filter((a) => a.role !== 'manager' && a.role !== 'admin')
  const [w0, w1] = SHIFT_WINDOW[slot.shift]

  const accountRow = (a: Account) => (
    <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span className="flex flex-col">
        <span className="font-bold">{a.display_name || a.full_name}</span>
        {a.full_name && a.full_name !== a.display_name && <span className="text-sm text-muted">{a.full_name}</span>}
      </span>
      <StoreButtons prefer={prefer} blocked={blocked} disabled={set.isPending} onPick={(m) => pick(m, null, a.id)} />
    </li>
  )

  return (
    <Sheet title={`${role === 'chief' ? '👔' : '🔸'} ${t(role === 'chief' ? 'storeLead.pick.chiefTitle' : 'storeLead.pick.subTitle')}`} onClose={onClose}>
      <p className="font-bold">
        {dayLabel(slot.businessDate)} {t(`shift.${slot.shift}`)} {hm(w0)}–{hm(w1)}
      </p>
      <p className="rounded-lg bg-blue-50 p-2 text-sm text-slate-800">{t(role === 'chief' ? 'storeLead.pick.chiefHelp' : 'storeLead.pick.subHelp')}</p>
      {set.error && <ErrorBox message={errorMessage(set.error)} />}
      {workers.isLoading || accounts.isLoading ? (
        <Spinner />
      ) : (
        <>
          <section>
            <h3 className="font-bold">🟢 {t('storeLead.pick.working')}</h3>
            {list.length === 0 && <p className="text-sm text-muted">{t('storeLead.pick.nobody')}</p>}
            <ul className="divide-y divide-line">
              {list.map((w) => {
                const l = rank.get(w.roster_name)
                return (
                  <li key={`${w.roster_name}${w.store_mark}${w.start_min}`}>
                    <button
                      type="button"
                      disabled={set.isPending}
                      onClick={() => pick(w.store_mark, w.roster_name, null)}
                      className="flex min-h-12 w-full items-center gap-2 py-2 text-left hover:bg-surface"
                    >
                      <span className="flex-1">
                        <b>{w.roster_name}</b>
                        {l?.lead_role && (
                          <span className="ml-1.5 rounded bg-amber-100 px-1.5 text-xs font-bold text-amber-900">
                            {l.lead_role === 'chief' ? '👔' : '🔸'} {t(l.lead_role === 'chief' ? 'storeLead.chief' : 'storeLead.sub')}
                          </span>
                        )}
                        <span className="block text-sm text-muted">
                          {STORE_BY_MARK[w.store_mark]?.ja} {hm(w.start_min)}–{hm(w.end_min)}
                        </span>
                      </span>
                      <span className="text-sm font-bold text-brand">{t('storeLead.pick.choose')} ›</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
          <section>
            <h3 className="font-bold">🧑‍💼 {t('storeLead.pick.managers')}</h3>
            <p className="text-sm text-slate-700">{t('storeLead.pick.storeHelp')}</p>
            <ul className="divide-y divide-line">{managers.map(accountRow)}</ul>
          </section>
          {others.length > 0 && (
            <section>
              <button type="button" onClick={() => setMore(!more)} className="min-h-11 font-bold text-brand-dark">
                {more ? '▲' : '▼'} {t('storeLead.pick.others', { n: others.length })}
              </button>
              {more && <ul className="divide-y divide-line">{others.map(accountRow)}</ul>}
            </section>
          )}
        </>
      )}
    </Sheet>
  )
}

/** 責任者・サブ責任者がいないシフト (managers): each date × shift, who runs each store, and a manager's choice. */
export function LeadMissingPage() {
  const { t } = useTranslation()
  const { isManager } = useAuth()
  const dayLabel = useDayLabel()
  const [days, setDays] = useState(2)
  const now = leadSlotAt(new Date())
  const to = addDays(now.businessDate, days)
  const rows = useStoreLeads(now.businessDate, to)
  const dates = useQuery({
    queryKey: ['shift_assignments', 'lead-dates', now.businessDate, days],
    queryFn: async () =>
      new Set(
        unwrap<{ business_date: string }[]>(
          await supabase.from('shift_assignments').select('business_date').gte('business_date', now.businessDate).lte('business_date', to),
        ).map((r) => r.business_date),
      ),
  })
  const set = useSetOverride()
  const [picking, setPicking] = useState<{ slot: LeadSlot; role: LeadRole; duty: ShiftDuty } | null>(null)
  if (!isManager) return null
  if (!rows.data || !dates.data) return <Spinner />
  const minute = minuteNow(now.businessDate)
  const items = slotsBetween(now.businessDate, to)
    .filter((s) => dates.data.has(s.businessDate) && slotRank(s.businessDate, s.shift) >= slotRank(now.businessDate, now.shift))
    .map((s) => {
      const duty = shiftDuty(rows.data, s.businessDate, s.shift)
      const isNow = s.businessDate === now.businessDate && s.shift === now.shift
      const missing = Object.values(duty.stores).some((segs) => segs.some((x) => !x.name && (!isNow || x.to > minute)))
      const manual = rows.data.filter((r) => r.manual && r.business_date === s.businessDate && r.shift === s.shift)
      return { slot: s, duty, missing, manual, isNow }
    })
    .filter((x) => x.missing || x.manual.length > 0)

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Link to="/" className="text-sm font-bold text-brand">
          ‹ {t('nav.home')}
        </Link>
        <h1 className="mt-1 text-[22px] font-bold">👔 {t('storeLead.page.title')}</h1>
        <p className="mt-1 text-sm text-slate-700">{t('storeLead.page.help')}</p>
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
        {[2, 6].map((d) => (
          <button key={d} type="button" onClick={() => setDays(d)} className={cx('min-h-10 rounded-md font-bold', days === d ? 'bg-white text-blue-900 shadow' : 'text-slate-600')}>
            {t(d === 2 ? 'storeLead.page.range3' : 'storeLead.page.range7')}
          </button>
        ))}
      </div>
      {set.error && <ErrorBox message={errorMessage(set.error)} />}
      {items.length === 0 && <Card className="text-center font-bold text-emerald-800">✓ {t('storeLead.page.none')}</Card>}
      {items.map(({ slot, duty, missing, manual, isNow }) => {
        const [w0, w1] = SHIFT_WINDOW[slot.shift]
        return (
          <Card key={`${slot.businessDate}${slot.shift}`} className={cx('flex flex-col gap-2', missing ? 'border-2 border-red-300' : 'border-2 border-violet-300')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-lg font-bold">
                {dayLabel(slot.businessDate)} {t(`shift.${slot.shift}`)}{' '}
                <span className="text-sm font-normal text-muted">
                  {hm(w0)}–{hm(w1)}
                </span>
              </p>
              {isNow && <span className="rounded-full bg-brand px-2 py-0.5 text-xs font-bold text-white">{t('storeLead.page.now')}</span>}
              <span className={cx('rounded-full px-2 py-0.5 text-xs font-bold', missing ? 'bg-red-100 text-red-800' : 'bg-violet-100 text-violet-900')}>
                {missing ? t('storeLead.missingShort') : `✋ ${t('storeLead.manual')}`}
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-lg bg-surface p-2 text-sm">
              <p className="flex flex-wrap gap-x-1">
                <span className="font-bold">👔 {t('storeLead.chiefBoth')}：</span>
                {joined(duty.chief, (s) => <ChiefText s={s} />)}
              </p>
              {LEAD_STORES.map((m) => (
                <p key={m} className="flex flex-wrap gap-x-1">
                  <span className="font-bold">🏠 {STORE_BY_MARK[m]?.short}：</span>
                  {joined(duty.stores[m] ?? [], (s) => <StoreText s={s} />)}
                </p>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(['chief', 'sub'] as const).map((role) => {
                const chosen = manual.find((r) => r.lead_role === role)
                return (
                  <div key={role} className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => setPicking({ slot, role, duty })}
                      className="min-h-12 rounded-xl border-[1.5px] border-brand bg-white px-1 text-[15px] font-bold whitespace-nowrap text-brand-dark hover:bg-brand-soft"
                    >
                      {role === 'chief' ? '👔' : '🔸'} {t(role === 'chief' ? 'storeLead.pick.chiefButton' : 'storeLead.pick.subButton')}
                    </button>
                    {chosen && (
                      <button
                        type="button"
                        disabled={set.isPending}
                        onClick={() => set.mutate({ date: slot.businessDate, shift: slot.shift, role, store: null, name: null, profile: null })}
                        className="min-h-10 rounded-lg text-sm font-bold text-red-700"
                      >
                        ✕ {t('storeLead.pick.clear', { name: chosen.roster_name })}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </Card>
        )
      })}
      <p className="text-xs text-slate-600">{t('storeLead.page.note')}</p>
      {picking && <PickSheet slot={picking.slot} role={picking.role} duty={picking.duty} onClose={() => setPicking(null)} />}
    </div>
  )
}
