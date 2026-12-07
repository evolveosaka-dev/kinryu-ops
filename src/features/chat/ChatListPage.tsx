import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { useMe } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { Button, Card, ErrorBox, PageTitle, Spinner } from '../../components/ui'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { useStaffDirectory, useStores } from '../../lib/queries'
import { useDayLabel } from '../schedule/style'
import { useAcceptChatNotice, useChatNotice, useInbox, useOpenDm, type ChatThread } from './data'

const ICON: Record<ChatThread['kind'], string> = { company: '📢', managers: '🛡️', store: '🏪', shift: '⏰', dm: '👤' }

/** Name of a thread in the list and the header. */
// eslint-disable-next-line react-refresh/only-export-components
export function useThreadTitle() {
  const { t } = useTranslation()
  const stores = useStores()
  const dayLabel = useDayLabel()
  return (th: Pick<ChatThread, 'kind' | 'store_id' | 'business_date' | 'shift' | 'other_name'>) => {
    if (th.kind === 'dm') return th.other_name ?? '—'
    if (th.kind === 'company') return t('chat.company')
    if (th.kind === 'managers') return t('chat.managers')
    if (th.kind === 'store') return stores.data?.find((s) => s.id === th.store_id)?.name_ja ?? t('chat.store')
    return t('chat.shiftGroup', { day: dayLabel(th.business_date!), shift: t(`shift.${th.shift}`) })
  }
}

function timeLabel(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  return sameDay ? d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : `${d.getMonth() + 1}/${d.getDate()}`
}

function ThreadRow({ th }: { th: ChatThread }) {
  const { t } = useTranslation()
  const title = useThreadTitle()
  const last = th.last_recalled ? t('chat.recalled') : th.last_body === '' ? `📷 ${t('chat.photo')}` : th.last_body
  return (
    <li>
      <Link to={`/chat/${th.id}`} className="flex items-center gap-3 p-3 hover:bg-surface">
        <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xl">
          {ICON[th.kind]}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-baseline justify-between gap-2">
            <span className={cx('truncate', th.unread > 0 ? 'font-bold' : 'font-semibold')}>
              {title(th)}
              {th.kind === 'dm' && th.other_active === false && <span className="ml-1 text-xs text-muted">（{t('chat.left')}）</span>}
            </span>
            <span className="shrink-0 text-xs text-muted">{timeLabel(th.last_message_at)}</span>
          </span>
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-sm text-muted">
              {last ? (th.kind !== 'dm' && th.last_author ? `${th.last_author}：${last}` : last) : t('chat.noMessages')}
            </span>
            {th.unread > 0 && <span className="min-w-6 shrink-0 rounded-full bg-red-600 px-1.5 text-center text-xs leading-6 font-bold text-white">{th.unread}</span>}
          </span>
        </span>
      </Link>
    </li>
  )
}

/** First time: who can read what (1-to-1 = only the two people). */
function NoticeCard() {
  const { t } = useTranslation()
  const accept = useAcceptChatNotice()
  return (
    <Card className="flex flex-col gap-2 border-2 border-brand">
      <h2 className="font-bold">💬 {t('chat.noticeTitle')}</h2>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
        <li>{t('chat.notice1')}</li>
        <li>{t('chat.notice2')}</li>
        <li>{t('chat.notice3')}</li>
        <li>{t('chat.notice4')}</li>
      </ul>
      {accept.error && <ErrorBox message={errorMessage(accept.error)} />}
      <Button onClick={() => accept.mutate()} disabled={accept.isPending}>
        {t('privacy.accept')}
      </Button>
    </Card>
  )
}

function NewDmSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const me = useMe()
  const navigate = useNavigate()
  const people = useStaffDirectory()
  const open = useOpenDm()
  const [q, setQ] = useState('')
  const list = (people.data ?? [])
    .filter((p) => p.id !== me.id)
    .filter((p) => !q.trim() || `${p.display_name} ${p.full_name ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <Sheet title={t('chat.newDm')} onClose={onClose}>
      <p className="text-sm text-slate-700">{t('chat.newDmHint')}</p>
      <input
        className="min-h-11 w-full rounded-lg border border-slate-300 px-3"
        placeholder={t('chat.search')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label={t('chat.search')}
      />
      {open.error && <ErrorBox message={errorMessage(open.error)} />}
      {people.isLoading ? (
        <Spinner />
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-white">
          {list.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                disabled={open.isPending}
                className="flex min-h-12 w-full items-center justify-between gap-2 px-3 text-left hover:bg-surface"
                onClick={() => open.mutate(p.id, { onSuccess: (id) => navigate(`/chat/${id}`) })}
              >
                <span className="font-bold">{p.display_name || p.full_name}</span>
                {p.full_name && p.full_name !== p.display_name && <span className="text-sm text-muted">{p.full_name}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  )
}

/** 連絡: groups, then 1-to-1 threads (newest first). */
export function ChatListPage() {
  const { t } = useTranslation()
  const notice = useChatNotice()
  const inbox = useInbox()
  const [picking, setPicking] = useState(false)
  const threads = inbox.data ?? []
  const groups = threads.filter((x) => x.kind !== 'dm')
  const dms = threads.filter((x) => x.kind === 'dm' && x.last_message_at)

  if (notice.isLoading) return <Spinner />
  return (
    <div className="flex flex-col gap-4">
      <PageTitle title={`💬 ${t('chat.title')}`} subtitle={t('chat.subtitle')} />
      {notice.data === false ? (
        <NoticeCard />
      ) : inbox.isLoading ? (
        <Spinner />
      ) : inbox.error ? (
        <ErrorBox message={errorMessage(inbox.error)} />
      ) : (
        <>
          <section className="flex flex-col gap-2">
            <h2 className="font-bold text-slate-700">{t('chat.groups')}</h2>
            <Card className="p-0">
              <ul className="divide-y divide-line">
                {groups.map((g) => (
                  <ThreadRow key={g.id} th={g} />
                ))}
              </ul>
            </Card>
          </section>
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-slate-700">{t('chat.direct')}</h2>
              <Button variant="secondary" className="min-h-10 px-3 text-sm" onClick={() => setPicking(true)}>
                ✏️ {t('chat.newDm')}
              </Button>
            </div>
            {dms.length === 0 ? (
              <Card className="text-sm text-muted">{t('chat.noDms')}</Card>
            ) : (
              <Card className="p-0">
                <ul className="divide-y divide-line">
                  {dms.map((d) => (
                    <ThreadRow key={d.id} th={d} />
                  ))}
                </ul>
              </Card>
            )}
            <p className="text-xs text-muted">🔒 {t('chat.privateNote')}</p>
          </section>
        </>
      )}
      {picking && <NewDmSheet onClose={() => setPicking(false)} />}
    </div>
  )
}
