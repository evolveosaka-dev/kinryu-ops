import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, NavLink, Outlet, Route, Routes } from 'react-router'
import { useMe } from '../../app/auth'
import { Card, ErrorBox, PageTitle, Spinner } from '../../components/ui'
import { leadSlotAt, nextLeadSlot, slotKey, slotsBetween, telHref, type LeadSlot, type ShiftLead } from '../../domain/shiftLead'
import { STORE_BY_MARK } from '../../domain/schedule'
import { STORE_PHONE, storeLeads, type StoreLeadRow } from '../../domain/storeLeads'
import { addDays, tokyoParts } from '../../domain/time'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { ProfilePage } from '../profile/ProfilePage'
import { ShiftChip } from '../schedule/parts'
import { useDayLabel } from '../schedule/style'
import { useShiftLeads, useStoreLeads } from '../lead/data'
import { RoleNow } from '../lead/LeadParts'

const VISITOR_STORES = ['⑤', '①']

// 金龍本部 accounts (role / status visitor, 2026-12-06; renamed 2026-12-22): シフト担当, 責任者 / サブ責任者
// of each store (with the store's phone) and 全店舗シフト. Every other screen and table is closed to them in the database.

const AllShiftsPage = lazy(async () => ({ default: (await import('../schedule/AllShiftsPage')).AllShiftsPage }))

function VisitorLayout() {
  const { t } = useTranslation()
  const me = useMe()
  const items = [
    { to: '/', icon: '👑', label: t('visitor.navLeads') },
    { to: '/all-shifts', icon: '🗓️', label: t('visitor.navShifts') },
    { to: '/profile', icon: '⚙️', label: t('nav.profile') },
  ]
  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-surface">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 bg-brand px-4 py-3 text-white">
        <Link to="/" className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white text-[15px] font-bold text-brand" aria-hidden>
            金
          </span>
          <span className="truncate text-[17px] font-bold">{t('app.title')}</span>
        </Link>
        <span className="max-w-[9rem] truncate rounded-full bg-white/20 px-3 py-1.5 text-sm font-bold">{me.display_name || me.full_name}</span>
      </header>
      <main className="flex-1 px-4 pt-5 pb-28">
        <Suspense fallback={<Spinner />}>
          <Outlet />
        </Suspense>
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-lg gap-1 border-t border-line bg-white px-1 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]" aria-label="main">
        {items.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            end={i.to === '/'}
            className={({ isActive }) =>
              cx('flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-xs', isActive ? 'bg-brand-soft font-bold text-brand' : 'text-slate-600')
            }
          >
            <span aria-hidden className="text-[21px] leading-none">
              {i.icon}
            </span>
            {i.label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

function SlotCard({ label, slot, lead, big }: { label: string; slot: LeadSlot; lead: ShiftLead | undefined; big?: boolean }) {
  const { t } = useTranslation()
  const dayLabel = useDayLabel()
  return (
    <Card className={cx('flex flex-col gap-2', big ? 'border-2 border-brand' : 'border border-line')}>
      <p className="flex flex-wrap items-center gap-2 font-bold text-brand">
        {label}
        <span className="text-ink">{dayLabel(slot.businessDate)}</span>
        <ShiftChip shift={slot.shift} />
        <span className="text-sm font-normal text-muted">{t(`shiftTime.${slot.shift}`)}</span>
      </p>
      {lead ? (
        <>
          <p className={cx('font-bold', big ? 'text-2xl' : 'text-xl')}>
            👑 {lead.roster_name}
            <span className="ml-2 text-sm font-normal text-muted">{t('visitor.bothStores')}</span>
          </p>
          {lead.store_mark && STORE_PHONE[lead.store_mark] ? (
            <a
              href={telHref(STORE_PHONE[lead.store_mark]!)}
              className="flex min-h-13 items-center justify-center gap-2 rounded-xl bg-brand text-[17px] font-bold text-white hover:bg-brand-dark"
            >
              📞 {t('visitor.callStore', { store: STORE_BY_MARK[lead.store_mark]?.ja, phone: STORE_PHONE[lead.store_mark] })}
            </a>
          ) : (
            <p className="text-sm text-muted">{t('visitor.offShift')}</p>
          )}
        </>
      ) : (
        <p className="font-bold text-red-700">{t('visitor.notSet')}</p>
      )}
    </Card>
  )
}

/** The minute of the business date now (遅番 after midnight → + 24 h). */
function minuteOf(slot: LeadSlot, at: Date): number {
  const { date, hour, minute } = tokyoParts(at)
  return (date > slot.businessDate ? 1440 : 0) + hour * 60 + minute
}

/** 責任者 / サブ責任者 on duty now at each store (+ who takes over next) and the store's phone. */
function StoresNowCard({ slot, rows }: { slot: LeadSlot; rows: StoreLeadRow[] }) {
  const { t } = useTranslation()
  const m = minuteOf(slot, new Date())
  return (
    <Card className="flex flex-col gap-3 border border-line">
      <h2 className="font-bold">👔 {t('visitor.storesNow')}</h2>
      {VISITOR_STORES.map((mark) => {
        const l = storeLeads(rows, slot.businessDate, slot.shift, mark)
        return (
          <div key={mark} className="flex flex-col gap-1 rounded-xl bg-surface p-3">
            <p className="font-bold">{STORE_BY_MARK[mark]?.ja}</p>
            {l.absent ? (
              <p className="font-bold text-red-700">{t('storeLead.absent')}</p>
            ) : (
              <>
                <RoleNow label={`👔 ${t('storeLead.chief')}`} segs={l.chief} minute={m} />
                <RoleNow label={`🔸 ${t('storeLead.sub')}`} segs={l.sub} minute={m} />
              </>
            )}
            <a href={telHref(STORE_PHONE[mark]!)} className="mt-1 flex min-h-11 items-center justify-center rounded-xl border-[1.5px] border-brand bg-white font-bold text-brand">
              📞 {STORE_PHONE[mark]}
            </a>
          </div>
        )
      })}
    </Card>
  )
}

/** ホーム of 金龍本部: シフト担当 now and next (store phone), 責任者 / サブ of each store now, then the week. */
function VisitorHome() {
  const { t } = useTranslation()
  const dayLabel = useDayLabel()
  const now = leadSlotAt(new Date())
  const next = nextLeadSlot(now)
  const to = addDays(now.businessDate, 7)
  const leads = useShiftLeads(now.businessDate, to, { refetchMinutes: 5 })
  const storeRows = useStoreLeads(now.businessDate, addDays(now.businessDate, 1), { refetchMinutes: 5 })
  const by = new Map((leads.data ?? []).map((l) => [slotKey(l.business_date, l.shift), l]))
  const get = (s: LeadSlot) => by.get(slotKey(s.businessDate, s.shift))
  const later = slotsBetween(now.businessDate, to).slice(2 + ['early', 'middle', 'late'].indexOf(now.shift))

  return (
    <div className="flex flex-col gap-4">
      <PageTitle title={t('visitor.title')} subtitle={t('visitor.subtitle')} />
      {leads.isLoading ? (
        <Spinner />
      ) : leads.error ? (
        <ErrorBox message={errorMessage(leads.error)} />
      ) : (
        <>
          <SlotCard label={t('visitor.now')} slot={now} lead={get(now)} big />
          <StoresNowCard slot={now} rows={storeRows.data ?? []} />
          <SlotCard label={t('visitor.next')} slot={next} lead={get(next)} />
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">{t('visitor.phoneNote')}</p>
          <section className="flex flex-col gap-2">
            <h2 className="font-bold">{t('visitor.week')}</h2>
            <Card className="p-0">
              <ul className="divide-y divide-line">
                {later.map((s) => {
                  const l = get(s)
                  return (
                    <li key={slotKey(s.businessDate, s.shift)} className="flex items-center gap-2 px-3 py-2.5">
                      <span className="w-20 shrink-0 text-sm font-bold">{dayLabel(s.businessDate)}</span>
                      <ShiftChip shift={s.shift} />
                      <span className={cx('flex-1 text-right font-bold', !l && 'text-red-700')}>{l ? l.roster_name : t('visitor.notSetShort')}</span>
                    </li>
                  )
                })}
              </ul>
            </Card>
          </section>
        </>
      )}
    </div>
  )
}

export function VisitorRoutes() {
  return (
    <Routes>
      <Route element={<VisitorLayout />}>
        <Route index element={<VisitorHome />} />
        <Route path="all-shifts" element={<AllShiftsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
