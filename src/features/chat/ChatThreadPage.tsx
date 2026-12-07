import { useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { useAuth, useMe } from '../../app/auth'
import { ErrorBox, Spinner } from '../../components/ui'
import { currentLocale } from '../../i18n'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { MediaError, prepareMedia } from '../../lib/media'
import { useThreadTitle } from './ChatListPage'
import {
  markRead,
  MAX_CHAT_IMAGES,
  translateMessages,
  uploadChatImage,
  useChangeMessage,
  useChatImageUrls,
  useInbox,
  useSendMessage,
  useThreadMessages,
  type ChatMessage,
} from './data'

const EDIT_MS = 60_000

const hm = (iso: string) =>
  new Date(iso).toLocaleTimeString('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
  })
const dayOf = (iso: string, lang: string) =>
  new Date(iso).toLocaleDateString(lang, {
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  })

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

function Bubble({
  m,
  mine,
  group,
  now,
  onEdit,
  onRecall,
  busy,
  urls,
  onOpen,
}: {
  m: ChatMessage
  urls: Map<string, string> | undefined
  onOpen: (url: string) => void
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
  const images = m.recalled_at ? [] : (m.images ?? [])

  return (
    <li className={cx('flex flex-col gap-0.5', mine ? 'items-end' : 'items-start')}>
      {group && !mine && <span className="px-1 text-xs font-bold text-slate-600">{m.author_name}</span>}
      {images.length > 0 && (
        <div className={cx('grid max-w-[85%] gap-1', images.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
          {images.map((p) => {
            const url = urls?.get(p)
            return url ? (
              <button
                key={p}
                type="button"
                className="overflow-hidden rounded-xl border border-line bg-white"
                onClick={() => onOpen(url)}
                aria-label={t('chat.photo')}
              >
                <img src={url} alt="" className="block max-h-64 w-full object-cover" loading="lazy" />
              </button>
            ) : (
              <span key={p} className="flex h-32 w-40 items-center justify-center rounded-xl border border-line bg-slate-100 text-2xl" aria-hidden>
                📷
              </span>
            )
          })}
        </div>
      )}
      {(m.recalled_at || text) && (
        <div
          className={cx(
            'max-w-[85%] rounded-2xl px-3.5 py-2 text-[16px] break-words whitespace-pre-wrap',
            m.recalled_at ? 'border border-dashed border-line bg-white text-muted italic' : mine ? 'bg-brand text-white' : 'border border-line bg-white',
          )}
        >
          {m.recalled_at ? t('chat.recalled') : text}
        </div>
      )}
      <span className="flex flex-wrap items-center gap-x-2 px-1 text-[11px] text-muted">
        {hm(m.created_at)}
        {m.edited_at && !m.recalled_at && <span>{t('chat.edited')}</span>}
        {mine && !m.recalled_at && Boolean(m.read_count) && (
          <span className="font-bold text-brand">{group ? t('chat.readN', { n: m.read_count }) : t('chat.read')}</span>
        )}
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
  const [photos, setPhotos] = useState<{ id: string; blob: Blob; mimeType: string; url: string }[]>([])
  const [uploading, setUploading] = useState(false)
  const [viewing, setViewing] = useState<string | null>(null)
  const clientId = useRef(crypto.randomUUID())
  const asked = useRef(new Set<string>())
  const bottom = useRef<HTMLDivElement>(null)
  const list = useMemo(() => messages.data ?? [], [messages.data])
  const group = thread ? thread.kind !== 'dm' : true
  const now = useNow(list.filter((m) => m.author_id === me.id && !m.recalled_at).map((m) => Date.parse(m.created_at)))
  const lastId = list.at(-1)?.id
  const urls = useChatImageUrls(list.flatMap((m) => (m.recalled_at ? [] : (m.images ?? [])))).data
  const canPhoto = isManager && group && thread?.kind !== 'dm'

  // read + scroll down whenever a new message arrives
  useEffect(() => {
    if (!lastId) return
    bottom.current?.scrollIntoView({ block: 'end' })
    void markRead(id).then(() => queryClient.invalidateQueries({ queryKey: ['chat', 'inbox'] }))
  }, [id, lastId, queryClient])

  // translate other people's messages written in another language (once per message)
  useEffect(() => {
    const locale = currentLocale()
    const need = list
      .filter((m) => m.author_id !== me.id && !m.recalled_at && m.body && m.lang !== locale && !m.translation && !asked.current.has(m.id))
      .map((m) => m.id)
    if (need.length === 0) return
    need.forEach((x) => asked.current.add(x))
    translateMessages(need.slice(-30))
      .then((n) => {
        if (n > 0)
          void queryClient.invalidateQueries({
            queryKey: ['chat', 'messages', id],
          })
      })
      .catch(() => undefined)
  }, [list, me.id, id, queryClient])

  const addPhotos = async (files: FileList | null) => {
    setError(null)
    const picked = [...(files ?? [])]
    if (photos.length + picked.length > MAX_CHAT_IMAGES) setError(t('chat.photoMax', { n: MAX_CHAT_IMAGES }))
    const next = [...photos]
    for (const f of picked.slice(0, MAX_CHAT_IMAGES - photos.length)) {
      try {
        const p = await prepareMedia(f)
        if (p.kind !== 'image') throw new MediaError('unsupported')
        next.push({
          id: p.id,
          blob: p.blob,
          mimeType: p.mimeType,
          url: URL.createObjectURL(p.blob),
        })
      } catch (e) {
        setError(t(`attach.${e instanceof MediaError ? e.code : 'unsupported'}`))
      }
    }
    setPhotos(next)
  }
  const removePhoto = (pid: string) =>
    setPhotos((ps) => {
      const p = ps.find((x) => x.id === pid)
      if (p) URL.revokeObjectURL(p.url)
      return ps.filter((x) => x.id !== pid)
    })

  const submit = async () => {
    const body = text.trim()
    if (!body && (editing || photos.length === 0)) return
    setError(null)
    try {
      if (editing) {
        await change.mutateAsync({ id: editing.id, body })
        setEditing(null)
      } else {
        setUploading(photos.length > 0)
        const images: string[] = []
        for (const p of photos) images.push(await uploadChatImage(id, p.blob, p.mimeType))
        await send.mutateAsync({ body, clientId: clientId.current, images })
        clientId.current = crypto.randomUUID()
        photos.forEach((p) => URL.revokeObjectURL(p.url))
        setPhotos([])
      }
      setText('')
    } catch (e) {
      setError(/too_late/.test(errorMessage(e)) ? t('chat.tooLate') : /groups_managers_only/.test(errorMessage(e)) ? t('chat.groupReadOnly') : errorMessage(e))
    } finally {
      setUploading(false)
    }
  }
  const recall = (m: ChatMessage) =>
    change.mutate(
      { id: m.id, body: null },
      {
        onError: (e) => setError(/too_late/.test(errorMessage(e)) ? t('chat.tooLate') : errorMessage(e)),
      },
    )

  return (
    <div className="flex min-h-[calc(100dvh-10rem)] flex-col gap-2">
      <div className="flex items-center gap-2">
        <Link
          to="/chat"
          className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-line bg-white text-xl font-bold"
          aria-label={t('chat.back')}
        >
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
                  urls={urls}
                  onOpen={setViewing}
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
          {photos.length > 0 && (
            <ul className="flex gap-2 overflow-x-auto py-1">
              {photos.map((p) => (
                <li key={p.id} className="relative shrink-0">
                  <img src={p.url} alt="" className="size-16 rounded-lg border border-line object-cover" />
                  <button
                    type="button"
                    onClick={() => removePhoto(p.id)}
                    className="absolute -top-2 -right-2 flex size-7 items-center justify-center rounded-full bg-slate-800 text-sm font-bold text-white"
                    aria-label={t('chat.removePhoto')}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
          {uploading && <p className="text-xs text-muted">{t('chat.uploading')}</p>}
          <div className="flex items-end gap-2">
            {canPhoto && !editing && (
              <label
                className={cx(
                  'flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-line bg-white text-xl',
                  photos.length >= MAX_CHAT_IMAGES && 'pointer-events-none opacity-40',
                )}
              >
                <span aria-hidden>📷</span>
                <span className="sr-only">{t('chat.addPhoto')}</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void addPhotos(e.target.files)
                    e.target.value = ''
                  }}
                />
              </label>
            )}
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
              disabled={(!text.trim() && (Boolean(editing) || photos.length === 0)) || send.isPending || change.isPending || uploading}
              onClick={() => void submit()}
              className="min-h-11 shrink-0 rounded-xl bg-brand px-4 font-bold text-white disabled:opacity-40"
            >
              {editing ? t('chat.save') : t('chat.send')}
            </button>
          </div>
        </div>
      )}
      {viewing && (
        <button
          type="button"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-2"
          onClick={() => setViewing(null)}
          aria-label={t('chat.close')}
        >
          <img src={viewing} alt="" className="max-h-full max-w-full object-contain" />
        </button>
      )}
    </div>
  )
}
