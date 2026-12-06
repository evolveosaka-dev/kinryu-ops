import { useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { useAuth, useMe } from '../../app/auth'
import { ErrorBox, Spinner } from '../../components/ui'
import { currentLocale } from '../../i18n'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { useThreadTitle } from './ChatListPage'
import { markRead, translateMessages, useChangeMessage, useInbox, useSendMessage, useThreadMessages, type ChatMessage } from './data'

const EDIT_MS = 60_000

const hm = (iso: string) => new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
const dayOf = (iso: string, lang: string) => new Date(iso).toLocaleDateString(lang, { month: 'numeric', day: 'numeric', weekday: 'short' })

/** Re-render every few seconds while some of my messages (sent at these times) can still be edited. */
function useNow(sentAt: number[]) {
  const [now, setNow] = useState(() => Date.now())
  const active = sentAt.some((x) => now - x < EDIT_MS)
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(id)
  }, [active])
  return now
}

function Bubble({ m, mine, group, now, onEdit, onRecall, busy }: {
  m: ChatMessage
  mine: boolean
  group: boolean
  now: number
  onEdit: () => void
  onRecall: () => void
  busy: boolean
}) {
  const { t } = useTranslation()
  const [original, setOriginal] = useState(false)
  const locale = currentLocale()
  const foreign = !mine && !m.recalled_at && m.lang !== locale
  const text = foreign && m.translation && !original ? m.translation : m.body
  const editable = mine && !m.recalled_at && now - Date.parse(m.created_at) < EDIT_MS

  return (
    <li className={cx('flex flex-col gap-0.5', mine ? 'items-end' : 'items-start')}>
      {group && !mine && <span className="px-1 text-xs font-bold text-slate-600">{m.author_name}</span>}
      <div
        className={cx(
          'max-w-[85%] rounded-2xl px-3.5 py-2 text-[16px] break-words whitespace-pre-wrap',
          m.recalled_at ? 'border border-dashed border-line bg-white text-muted italic' : mine ? 'bg-brand text-white' : 'border border-line bg-white',
        )}
      >
        {m.recalled_at ? t('chat.recalled') : text}
      </div>
      <span className="flex flex-wrap items-center gap-x-2 px-1 text-[11px] text-muted">
        {hm(m.created_at)}
        {m.edited_at && !m.recalled_at && <span>{t('chat.edited')}</span>}
        {mine && !m.recalled_at && Boolean(m.read_count) && <span className="font-bold text-brand">{group ? t('chat.readN', { n: m.read_count }) : t('chat.read')}</span>}
        {foreign && !m.translation && <span>{t('chat.translating')}</span>}
        {foreign && m.translation && (
          <button type="button" className="font-bold text-brand underline" onClick={() => setOriginal(!original)}>
            {original ? t('chat.showTranslation') : t('chat.showOriginal')}
          </button>
        )}
        {editable && (
          <>
            <button type="button" disabled={busy} className="min-h-8 font-bold text-brand underline" onClick={onEdit}>
              {t('chat.edit')}
            </button>
            <button type="button" disabled={busy} className="min-h-8 font-bold text-red-700 underline" onClick={onRecall}>
              {t('chat.recall')}
            </button>
          </>
        )}
      </span>
    </li>
  )
}

export function ChatThreadPage() {
  const { t, i18n } = useTranslation()
  const { id = '' } = useParams()
  const me = useMe()
  const { isManager } = useAuth()
  const queryClient = useQueryClient()
  const inbox = useInbox()
  const title = useThreadTitle()
  const thread = inbox.data?.find((x) => x.id === id)
  const messages = useThreadMessages(id)
  const send = useSendMessage(id)
  const change = useChangeMessage(id)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<ChatMessage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const clientId = useRef(crypto.randomUUID())
  const asked = useRef(new Set<string>())
  const bottom = useRef<HTMLDivElement>(null)
  const list = useMemo(() => messages.data ?? [], [messages.data])
  const group = thread ? thread.kind !== 'dm' : true
  const now = useNow(list.filter((m) => m.author_id === me.id && !m.recalled_at).map((m) => Date.parse(m.created_at)))
  const lastId = list.at(-1)?.id

  // read + scroll down whenever a new message arrives
  useEffect(() => {
    if (!lastId) return
    bottom.current?.scrollIntoView({ block: 'end' })
    void markRead(id).then(() => queryClient.invalidateQueries({ queryKey: ['chat', 'inbox'] }))
  }, [id, lastId, queryClient])

  // translate other people's messages written in another language (once per message)
  useEffect(() => {
    const locale = currentLocale()
    const need = list.filter((m) => m.author_id !== me.id && !m.recalled_at && m.lang !== locale && !m.translation && !asked.current.has(m.id)).map((m) => m.id)
    if (need.length === 0) return
    need.forEach((x) => asked.current.add(x))
    translateMessages(need.slice(-30))
      .then((n) => {
        if (n > 0) void queryClient.invalidateQueries({ queryKey: ['chat', 'messages', id] })
      })
      .catch(() => undefined)
  }, [list, me.id, id, queryClient])

  const submit = async () => {
    const body = text.trim()
    if (!body) return
    setError(null)
    try {
      if (editing) {
        await change.mutateAsync({ id: editing.id, body })
        setEditing(null)
      } else {
        await send.mutateAsync({ body, clientId: clientId.current })
        clientId.current = crypto.randomUUID()
      }
      setText('')
    } catch (e) {
      setError(/too_late/.test(errorMessage(e)) ? t('chat.tooLate') : /groups_managers_only/.test(errorMessage(e)) ? t('chat.groupReadOnly') : errorMessage(e))
    }
  }
  const recall = (m: ChatMessage) =>
    change.mutate({ id: m.id, body: null }, { onError: (e) => setError(/too_late/.test(errorMessage(e)) ? t('chat.tooLate') : errorMessage(e)) })

  return (
    <div className="flex min-h-[calc(100dvh-10rem)] flex-col gap-2">
      <div className="flex items-center gap-2">
        <Link to="/chat" className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-line bg-white text-xl font-bold" aria-label={t('chat.back')}>
          ‹
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{thread ? title(thread) : t('chat.title')}</h1>
      </div>
      {thread && thread.kind === 'dm' && <p className="text-xs text-muted">🔒 {t('chat.privateNote')}</p>}
      {thread && thread.kind === 'shift' && <p className="text-xs text-muted">{t('chat.shiftHint')}</p>}

      {messages.isLoading ? (
        <Spinner />
      ) : messages.error ? (
        <ErrorBox message={errorMessage(messages.error)} />
      ) : list.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">{t('chat.empty')}</p>
      ) : (
        <ol className="flex flex-1 flex-col gap-3 py-2">
          {list.map((m, i) => {
            const d = dayOf(m.created_at, i18n.language)
            const sep = i === 0 || dayOf(list[i - 1]!.created_at, i18n.language) !== d
            return (
              <Fragment key={m.id}>
                {sep && <li className="self-center rounded-full bg-slate-200 px-3 py-0.5 text-xs text-slate-700">{d}</li>}
                <Bubble
                  m={m}
                  mine={m.author_id === me.id}
                  group={group}
                  now={now}
                  busy={change.isPending}
                  onEdit={() => {
                    setEditing(m)
                    setText(m.body)
                  }}
                  onRecall={() => recall(m)}
                />
              </Fragment>
            )
          })}
        </ol>
      )}
      <div ref={bottom} />

      {thread?.kind === 'dm' && thread.other_active === false ? (
        <p className="rounded-xl bg-slate-100 p-3 text-center text-sm text-muted">{t('chat.leftCannotSend')}</p>
      ) : group && !isManager ? (
        <p className="rounded-xl bg-slate-100 p-3 text-center text-sm text-muted">📢 {t('chat.groupReadOnly')}</p>
      ) : (
        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 -mx-4 mt-auto flex flex-col gap-1 border-t border-line bg-white/95 px-3 py-2 backdrop-blur">
          {editing && (
            <p className="flex items-center justify-between text-xs font-bold text-brand">
              ✏️ {t('chat.editing')}
              <button
                type="button"
                className="min-h-8 px-2 text-slate-600 underline"
                onClick={() => {
                  setEditing(null)
                  setText('')
                }}
              >
                {t('action.cancel')}
              </button>
            </p>
          )}
          {error && <ErrorBox message={error} />}
          <div className="flex items-end gap-2">
            <textarea
              className="max-h-32 min-h-11 flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2 text-[16px]"
              rows={Math.min(4, Math.max(1, text.split('\n').length))}
              maxLength={2000}
              placeholder={t('chat.placeholder')}
              aria-label={t('chat.placeholder')}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button
              type="button"
              disabled={!text.trim() || send.isPending || change.isPending}
              onClick={() => void submit()}
              className="min-h-11 shrink-0 rounded-xl bg-brand px-4 font-bold text-white disabled:opacity-40"
            >
              {editing ? t('chat.save') : t('chat.send')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
