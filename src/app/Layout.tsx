import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, Outlet } from 'react-router'
import { UploadStatus } from '../features/attachments/UploadStatus'
import { useUnreadComments } from '../features/comments/Comments'
import { unreadTotal, useChatRealtime, useInbox } from '../features/chat/data'
import { useAppBadge } from '../lib/appBadge'
import { useApprovals } from '../features/manager/approvals'
import { cx } from '../lib/cx'
import { syncPush } from '../lib/push'
import { familyName } from '../lib/format'
import { useAuth } from './auth'

export function Layout() {
  const { t } = useTranslation()
  const { canPatrol, isManager, profile } = useAuth()
  const comments = useUnreadComments().data
  const unread = comments?.total ?? 0
  const userId = profile?.id
  const inbox = useInbox().data
  const chatUnread = unreadTotal(inbox)
  const approvals = useApprovals()
  useAppBadge(comments && inbox && approvals !== undefined ? unread + chatUnread + approvals : undefined)
  useChatRealtime(userId)

  // web push: keep this phone saved under the signed-in person (failures only mean no notifications)
  useEffect(() => {
    if (userId) syncPush().catch(() => undefined)
  }, [userId])

  // Coloured icons + text: recognisable at a glance for staff who read Japanese slowly.
  const items = [
    { to: '/', icon: '🏠', label: t('nav.home') },
    { to: '/chorei', icon: '📣', label: t('nav.chorei') },
    ...(canPatrol ? [{ to: '/patrol', icon: '🔍', label: t('nav.patrol') }] : []),
    { to: '/history', icon: '🗂️', label: t('nav.history'), badge: unread },
    ...(isManager ? [{ to: '/manager', icon: '📊', label: t('nav.manager'), badge: approvals }] : []),
    { to: '/chat', icon: '💬', label: t('nav.chat'), badge: chatUnread },
  ]

  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-surface">
      <header className="sticky top-0 z-20 flex print:hidden items-center justify-between gap-2 bg-brand px-4 py-3 text-white">
        <Link to="/" className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white text-[15px] font-bold text-brand" aria-hidden>
            金
          </span>
          <span className="truncate text-[17px] font-bold">{t('app.title')}</span>
        </Link>
        <Link
          to="/profile"
          className="flex h-9 max-w-[7.5rem] shrink-0 items-center rounded-full bg-white/20 px-3.5 text-[15px] font-bold text-white"
          aria-label={t('nav.profile')}
        >
          <span className="truncate">{familyName(profile?.full_name, profile?.display_name)}</span>
        </Link>
      </header>
      <UploadStatus />
      <main className="flex-1 px-4 pt-5 pb-28">
        <Outlet />
      </main>
      <nav
        className="fixed inset-x-0 bottom-0 z-20 mx-auto flex print:hidden max-w-lg gap-1 border-t border-line bg-white px-1 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        aria-label="main"
      >
        {items.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            end={i.to === '/'}
            className={({ isActive }) =>
              cx(
                'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-xs',
                isActive ? 'bg-brand-soft font-bold text-brand' : 'text-slate-600',
              )
            }
          >
            <span aria-hidden className="relative text-[21px] leading-none">
              {i.icon}
              {Boolean(i.badge) && (
                <span className="absolute -top-1.5 -right-3 min-w-5 rounded-full bg-red-600 px-1 text-center text-xs leading-5 font-bold text-white">{i.badge}</span>
              )}
            </span>
            {i.label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
