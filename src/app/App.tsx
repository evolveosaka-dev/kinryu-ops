import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router'
import { Button, ErrorBox, Spinner } from '../components/ui'
import { LoginPage } from '../features/auth/LoginPage'
import { UpdatePasswordPage } from '../features/auth/UpdatePasswordPage'
import { ChoreiFormPage } from '../features/chorei/ChoreiFormPage'
import { GenkoPage } from '../features/genko/GenkoPage'
import { HistoryPage } from '../features/history/HistoryPage'
import { PatrolFormPage } from '../features/patrol/PatrolFormPage'
import { FullNamePage, InactivePage, PendingPage, PrivacyPage, RejectedPage } from '../features/profile/GatePages'
import { ProfilePage } from '../features/profile/ProfilePage'
import { errorMessage } from '../lib/format'
import { isConfigured, supabase } from '../lib/supabase'
import { STAFF_ISSUES_ENABLED } from '../domain/issues'
import { PRIVACY_VERSION } from '../domain/shiftLead'
import { VisitorRoutes } from '../features/visitor/VisitorApp'
import { LeadMissingPage } from '../features/lead/LeadMissingPage'
import { useAuth } from './auth'
import { HomePage } from './HomePage'
import { Layout } from './Layout'

// Manager screens are loaded only for managers (keeps the staff bundle small).
const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazy(async () => ({ default: (await load())[name] }))
const DashboardPage = page(() => import('../features/manager/DashboardPage'), 'DashboardPage')
const ChoreiAdminPage = page(() => import('../features/manager/ChoreiAdminPage'), 'ChoreiAdminPage')
const PatrolAdminPage = page(() => import('../features/manager/PatrolAdminPage'), 'PatrolAdminPage')
const PatrolBackfillPage = page(() => import('../features/manager/PatrolBackfillPage'), 'PatrolBackfillPage')
const StaffPage = page(() => import('../features/manager/StaffPage'), 'StaffPage')
const StatsPage = page(() => import('../features/manager/StatsPage'), 'StatsPage')
const SettingsPage = page(() => import('../features/manager/SettingsPage'), 'SettingsPage')
const TargetsPage = page(() => import('../features/manager/TargetsPage'), 'TargetsPage')
const UsersPage = page(() => import('../features/manager/UsersPage'), 'UsersPage')
const RosterPage = page(() => import('../features/manager/RosterPage'), 'RosterPage')
const SyncPage = page(() => import('../features/manager/SyncPage'), 'SyncPage')
const NotifyPage = page(() => import('../features/manager/NotifyPage'), 'NotifyPage')
const ShiftRequestsAdminPage = page(() => import('../features/manager/ShiftRequestsAdminPage'), 'ShiftRequestsAdminPage')
const ShiftImportPage = page(() => import('../features/manager/ShiftImportPage'), 'ShiftImportPage')
const ChatListPage = page(() => import('../features/chat/ChatListPage'), 'ChatListPage')
const ChatThreadPage = page(() => import('../features/chat/ChatThreadPage'), 'ChatThreadPage')
const SchedulePage = page(() => import('../features/schedule/SchedulePage'), 'SchedulePage')
const AllShiftsPage = page(() => import('../features/schedule/AllShiftsPage'), 'AllShiftsPage')
const ManualListPage = page(() => import('../features/learn/LearnListPage'), 'ManualListPage')
const VideoListPage = page(() => import('../features/learn/LearnListPage'), 'VideoListPage')
const SkillsPage = page(() => import('../features/learn/LearnListPage'), 'SkillsPage')
const LearnItemPage = page(() => import('../features/learn/LearnItemPage'), 'LearnItemPage')
const LearnEditPage = page(() => import('../features/learn/LearnEditPage'), 'LearnEditPage')
const SalesPage = page(() => import('../features/sales/SalesPage'), 'SalesPage')
const SalesAdminPage = page(() => import('../features/manager/SalesAdminPage'), 'SalesAdminPage')
const AnalysisPage = page(() => import('../features/manager/analysis/AnalysisPage'), 'AnalysisPage')
const StockPage = page(() => import('../features/stock/StockPage'), 'StockPage')
const StockItemsPage = page(() => import('../features/manager/StockItemsPage'), 'StockItemsPage')
const EquipmentPage = page(() => import('../features/manager/EquipmentPage'), 'EquipmentPage')
const HqPage = page(() => import('../features/hq/HqPage'), 'HqPage')
const HqReportsPage = page(() => import('../features/hq/HqReportsPage'), 'HqReportsPage')
const EmergencyContactsPage = page(() => import('../features/manager/EmergencyContactsPage'), 'EmergencyContactsPage')
const ShiftRequestPage = page(() => import('../features/shift/ShiftRequestPage'), 'ShiftRequestPage')
const AbsencePage = page(() => import('../features/shift/AbsencePage'), 'AbsencePage')
const AttendanceAdminPage = page(() => import('../features/manager/AttendanceAdminPage'), 'AttendanceAdminPage')
const SystemPage = page(() => import('../features/manager/SystemPage'), 'SystemPage')
const IncidentsAdminPage = page(() => import('../features/manager/IncidentsAdminPage'), 'IncidentsAdminPage')
const IncidentPage = page(() => import('../features/incident/IncidentPage'), 'IncidentPage')
const LostItemsPage = page(() => import('../features/lost/LostItemsPage'), 'LostItemsPage')
const LostItemsAdminPage = page(() => import('../features/lost/LostItemsPage'), 'LostItemsAdminPage')
const ReportsPage = page(() => import('../features/manager/ReportsPage'), 'ReportsPage')
const PayrollPage = page(() => import('../features/manager/payroll/PayrollPage'), 'PayrollPage')
const PaidLeavePage = page(() => import('../features/manager/payroll/PaidLeavePage'), 'PaidLeavePage')

/** Decides which screen a visitor may see: login → approval → privacy notice → app. */
function Gate() {
  const { t } = useTranslation()
  const { session, initializing, recovery, profile, profileLoading, profileError, refreshProfile, canPatrol, isManager } = useAuth()

  const location = useLocation()

  // 朝礼原稿 is public: shareable link / QR code, no login needed
  if (location.pathname === '/genko') return <GenkoPage />
  if (!isConfigured) return <ErrorBox message={t('error.notConfigured')} />
  if (initializing) return <Spinner label={t('action.loading')} />
  if (recovery && session) return <UpdatePasswordPage />
  if (!session) return <LoginPage />
  if (profileLoading) return <Spinner label={t('action.loading')} />
  if (!profile) {
    return (
      <div className="mx-auto flex max-w-md flex-col gap-3 p-6">
        <ErrorBox message={profileError ? errorMessage(profileError) : t('error.generic')} />
        <Button onClick={() => void refreshProfile()}>{t('action.retry')}</Button>
        <Button variant="ghost" onClick={() => void supabase.auth.signOut()}>
          {t('action.signOut')}
        </Button>
      </div>
    )
  }
  if (profile.status === 'inactive') return <InactivePage />
  if (profile.status === 'rejected') return <RejectedPage />
  if (!profile.full_name) return <FullNamePage />
  if (profile.status === 'pending') return <PendingPage />
  // version 2 (2026-12-06): 金龍社 sees the schedule and the シフト担当's phone → everyone accepts again
  if (!profile.privacy_accepted_at || (profile.privacy_version ?? 0) < PRIVACY_VERSION) return <PrivacyPage />
  if (profile.status === 'visitor') return <VisitorRoutes />

  return (
    <Suspense fallback={<Spinner />}>
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="chorei" element={<ChoreiFormPage />} />
        {canPatrol && <Route path="patrol" element={<PatrolFormPage />} />}
        <Route path="history" element={<HistoryPage />} />
        <Route path="shift-request" element={<ShiftRequestPage />} />
        <Route path="absence" element={<AbsencePage />} />
        <Route path="incident" element={<IncidentPage />} />
        <Route path="lost-items" element={<LostItemsPage />} />
        <Route path="hq-reports" element={<HqReportsPage />} />
        <Route path="schedule" element={<SchedulePage />} />
        <Route path="stock" element={<StockPage />} />
        <Route path="sales" element={<SalesPage />} />
        <Route path="all-shifts" element={<AllShiftsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="chat" element={<ChatListPage />} />
        <Route path="chat/:id" element={<ChatThreadPage />} />
        <Route path="learn/manual" element={<ManualListPage />} />
        <Route path="learn/videos" element={<VideoListPage />} />
        <Route path="learn/skills" element={<SkillsPage />} />
        <Route path="learn/:id" element={<LearnItemPage />} />
        {isManager && <Route path="learn/edit/:id" element={<LearnEditPage />} />}
        {isManager && <Route path="lead-missing" element={<LeadMissingPage />} />}
        {isManager && (
          <Route path="manager">
            <Route index element={<DashboardPage />} />
            <Route path="chorei" element={<ChoreiAdminPage />} />
            <Route path="patrol" element={<PatrolAdminPage />} />
            <Route path="patrol/new" element={<PatrolBackfillPage />} />
            {STAFF_ISSUES_ENABLED && <Route path="staff" element={<StaffPage />} />}
            <Route path="stats" element={<StatsPage />} />
            {/* 巡回時間 is a section of 巡回 now */}
            <Route path="hours" element={<Navigate to="/manager/patrol" replace />} />
            <Route path="sales" element={<SalesAdminPage />} />
            <Route path="attendance" element={<AttendanceAdminPage />} />
            <Route path="incidents" element={<IncidentsAdminPage />} />
            <Route path="lost-items" element={<LostItemsAdminPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="payroll" element={<PayrollPage />} />
            <Route path="paid-leave" element={<PaidLeavePage />} />
            <Route path="analysis" element={<AnalysisPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="targets" element={<TargetsPage />} />
            <Route path="stock-items" element={<StockItemsPage />} />
            <Route path="emergency-contacts" element={<EmergencyContactsPage />} />
            <Route path="hq" element={<HqPage />} />
            <Route path="equipment" element={<EquipmentPage />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="roster" element={<RosterPage />} />
            <Route path="sync" element={<SyncPage />} />
            <Route path="system" element={<SystemPage />} />
            <Route path="notify" element={<NotifyPage />} />
            <Route path="shift-requests" element={<ShiftRequestsAdminPage />} />
            <Route path="shift-import" element={<ShiftImportPage />} />
          </Route>
        )}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </Suspense>
  )
}

export function App() {
  return (
    <HashRouter>
      <Gate />
    </HashRouter>
  )
}
