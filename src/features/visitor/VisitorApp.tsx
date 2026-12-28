import { lazy, Suspense, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, NavLink, Outlet, Route, Routes } from 'react-router'
import { useMe } from '../../app/auth'
import { Card, ErrorBox, PageTitle, Spinner } from '../../components/ui'
import { leadSlotAt, nextLeadSlot, telHref, type LeadSlot } from '../../domain/shiftLead'
import { STORE_BY_MARK } from '../../domain/schedule'
import { LEAD_STORES, minuteNow, SHIFT_WINDOW, shiftDuty, STORE_PHONE, type StoreLeadRow, type StoreSeg } from '../../domain/storeLeads'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { syncPush } from '../../lib/push'
import { useHqReports } from '../hq/reportData'
import { SetupGuide } from '../install/SetupGuide'
import { ProfilePage } from '../profile/ProfilePage'
import { ShiftChip } from '../schedule/parts'
import { useDayLabel } from '../schedule/style'
import { useStoreLeads } from '../lead/data'
import { RoleNow } from '../lead/LeadParts'

// 金龍本部 accounts (role / status visitor, 2026-12-06; renamed 2026-12-22): 責任者 (both stores) / サブ責任者
// of each store (with the store's phone) and 全店舗シフト. Every other screen and table is closed to them in the database.

const AllShiftsPage = lazy(async () => ({ default: (await import('../schedule/AllShiftsPage')).AllShiftsPage }))
const HqPage = lazy(async () => ({ default: (await import('../hq/HqPage')).HqPage }))
const HqReportsPage = lazy(async () => ({ default: (await import('../hq/HqReportsPage')).HqReportsPage }))

function VisitorLayout() {
  const { t } = useTranslation()
  const me = useMe()
  const waiting = (useHqReports().data ?? []).filter((r) => r.status === 'open' && !r.to_role).length
  // keep this phone saved for notifications (failures only mean no notifications)
  useEffect(() => {
    syncPush().catch(() => undefined)
  }, [me.id])
  const items = [
    { to: '/', icon: '👔', label: t('visitor.navLeads') },
    { to: '/hq-reports', icon: '📨', label: t('visitor.navReports'), badge: waiting },
    { to: '/hq', icon: '☎️', label: t('visitor.navHq') },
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
            <span aria-hidden className="relative text-[21px] leading-none">
              {i.icon}
              {Boolean(i.badge) && <span className="absolute -top-1.5 -right-3 min-w-5 rounded-full bg-red-600 px-1 text-center text-xs leading-5 font-bold text-white">{i.badge}</span>}
            </span>
            {i.label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

/** One shift: 責任者 of both stores and who runs each store (now = at this minute, else from the shift start), + store phones. */
function DutyCard({ label, slot, rows, minute, big, msg }: { label: string; slot: LeadSlot; rows: StoreLeadRow[]; minute: number; big?: boolean; msg: 'now' | 'next' }) {
  const { t } = useTranslation()
  const dayLabel = useDayLabel()
  const duty = shiftDuty(rows, slot.businessDate, slot.shift)
  const roleLabel = (x: StoreSeg) => (x.role ? `（${t(x.role === 'chief' ? 'storeLead.chief' : 'storeLead.sub')}）` : '')
  return (
    <Card className={cx('flex flex-col gap-3', big ? 'border-2 border-brand' : 'border border-line')}>
      <p className="flex flex-wrap items-center gap-2 font-bold text-brand">
        {label}
        <span className="text-ink">{dayLabel(slot.businessDate)}</span>
        <ShiftChip shift={slot.shift} />
        <span className="text-sm font-normal text-muted">{t(`shiftTime.${slot.shift}`)}</span>
      </p>
      <RoleNow label={`👔 ${t('storeLead.chiefBoth')}`} segs={duty.chief} minute={minute} extra={(c) => `（${STORE_BY_MARK[c.store ?? '']?.ja ?? ''}）`} />
      <Link to={`/hq-reports?msg=${msg}`} className="flex min-h-11 items-center justify-center rounded-xl bg-brand font-bold text-white">
        💬 {t('hqr.msg.toLead')}
      </Link>
      {LEAD_STORES.map((mark) => (
        <div key={mark} className="flex flex-col gap-1 rounded-xl bg-surface p-3">
          <RoleNow label={STORE_BY_MARK[mark]?.ja ?? mark} segs={duty.stores[mark] ?? []} minute={minute} extra={roleLabel} />
          <a href={telHref(STORE_PHONE[mark]!)} className="mt-1 flex min-h-11 items-center justify-center rounded-xl border-[1.5px] border-brand bg-white font-bold text-brand">
            📞 {t('visitor.callStore', { store: STORE_BY_MARK[mark]?.ja, phone: STORE_PHONE[mark] })}
          </a>
        </div>
      ))}
    </Card>
  )
}

/** ホーム of 金龍本部: 責任者 / サブ責任者 now and in the next shift (no list of later days: owner, 2026-12-28). */
function VisitorHome() {
  const { t } = useTranslation()
  const now = leadSlotAt(new Date())
  const next = nextLeadSlot(now)
  const q = useStoreLeads(now.businessDate, next.businessDate, { refetchMinutes: 5 })
  const rows = q.data ?? []

  return (
    <div className="flex flex-col gap-4">
      <SetupGuide />
      <PageTitle title={t('visitor.title')} subtitle={t('visitor.subtitle')} />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox message={errorMessage(q.error)} />
      ) : (
        <>
          <DutyCard label={t('visitor.now')} slot={now} rows={rows} minute={minuteNow(now.businessDate)} big msg="now" />
          <DutyCard label={t('visitor.next')} slot={next} rows={rows} minute={SHIFT_WINDOW[next.shift][0]} msg="next" />
          <Link to="/hq-reports?msg=manager" className="flex min-h-12 items-center justify-center rounded-xl border-[1.5px] border-brand bg-white font-bold text-brand">
            👥 {t('hqr.msg.toManagers')}
          </Link>
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">{t('visitor.phoneNote')}</p>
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
        <Route path="hq-reports" element={<HqReportsPage />} />
        <Route path="hq" element={<HqPage />} />
        <Route path="all-shifts" element={<AllShiftsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
