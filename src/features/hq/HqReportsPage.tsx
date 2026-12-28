import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation, useSearchParams } from 'react-router'
import { useAuth, useMe } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { useToast } from '../../components/Toast'
import { Button, Card, Checkbox, ErrorBox, PageTitle, Segmented, Spinner, TextArea } from '../../components/ui'
import { INCIDENT_ICON, type IncidentKind } from '../../domain/incident'
import { formatShortDate, formatTokyoTime, tokyoParts } from '../../domain/time'
import { currentLocale } from '../../i18n'
import { cx } from '../../lib/cx'
import { errorMessage, storeName } from '../../lib/format'
import { unwrap, useStores } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { Translated } from '../comments/Comments'
import { useDayLabel } from '../schedule/style'
import { TranslationCancelled, useTranslationGate } from '../translate/useTranslationGate'
import { NewMessage } from './NewMessage'
import { HQ_KINDS, useHqAccess, useHqMessages, useHqReports, type HqReport } from './reportData'

const STATUS_STYLE = { open: 'bg-red-100 text-red-800', confirmed: 'bg-sky-100 text-sky-900', closed: 'bg-slate-200 text-slate-700' }
const stamp = (iso: string) => `${formatShortDate(tokyoParts(new Date(iso)).date)} ${formatTokyoTime(new Date(iso))}`

/** Title and origin line of a report (store → 金龍本部) or a message (金龍本部 → 責任者 / 管理者). */
function useHead() {
  const { t } = useTranslation()
  const stores = useStores()
  const dayLabel = useDayLabel()
  return (r: HqReport) =>
    r.to_role
      ? {
          title: `💬 ${t(r.to_role === 'lead' ? 'hqr.msg.fromLead' : 'hqr.msg.fromManager')}`,
          from: `${stamp(r.created_at)}・${r.created_name}${r.slot_date && r.slot_shift ? ` → ${r.lead_name}（${dayLabel(r.slot_date)} ${t(`shift.${r.slot_shift}`)}）` : ''}`,
        }
      : {
          title: r.kind ? `${INCIDENT_ICON[r.kind]} ${t(`incident.kinds.${r.kind}`)}` : '',
          from: `${stamp(r.created_at)}・${storeName(stores.data?.find((s) => s.id === r.store_id), currentLocale())}・${r.created_name}`,
        }
}

function Chips({ r }: { r: HqReport }) {
  const { t } = useTranslation()
  const chip = 'rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap'
  return (
    <span className="flex flex-wrap gap-1">
      <span className={cx(chip, STATUS_STYLE[r.status])}>{r.to_role && r.status !== 'closed' ? t(r.status === 'open' ? 'hqr.msg.stOpen' : 'hqr.msg.stConfirmed') : t(`hqr.status.${r.status}`)}</span>
      {r.urgent && <span className={cx(chip, 'bg-red-600 text-white')}>{t('hqr.urgent')}</span>}
      {r.is_test && <span className={cx(chip, 'bg-violet-100 text-violet-900')}>🧪 {t('hqr.test')}</span>}
    </span>
  )
}

export function HqReportRow({ r, onOpen }: { r: HqReport; onOpen: () => void }) {
  const head = useHead()(r)
  return (
    <button type="button" onClick={onOpen} className={cx('flex w-full flex-col gap-1 rounded-2xl border bg-white p-3.5 text-left hover:bg-surface', r.status === 'open' ? 'border-2 border-red-300' : 'border-line')}>
      <span className="flex items-start justify-between gap-2">
        <span className="font-bold">{head.title}</span>
        <Chips r={r} />
      </span>
      <span className="line-clamp-2 break-words">{r.body}</span>
      <span className="text-sm text-muted">{head.from}</span>
    </button>
  )
}

function Detail({ r, onClose }: { r: HqReport; onClose: () => void }) {
  const { t } = useTranslation()
  const me = useMe()
  const { isManager } = useAuth()
  const toast = useToast()
  const queryClient = useQueryClient()
  const gate = useTranslationGate()
  const messages = useHqMessages(r.id)
  const [text, setText] = useState('')
  const isHq = me.role === 'visitor'
  const head = useHead()(r)
  // the side that was written to confirms
  const toConfirm = isHq !== Boolean(r.to_role)
  // the demo account works on 🧪 reports only (hq_report_lock)
  const readOnly = Boolean(me.is_test_account) && !r.is_test
  // a サブ責任者 may have sent somebody else's record: no link when it cannot be opened
  const record = useQuery({
    queryKey: ['hq', 'record', r.incident_id],
    enabled: !isHq && Boolean(r.incident_id),
    queryFn: async () => unwrap<{ id: string }[]>(await supabase.from('incidents').select('id').eq('id', r.incident_id!)),
  })
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['hq'] })
  const act = useMutation({
    mutationFn: async (action: 'confirmed' | 'closed' | 'reopened') => unwrap(await supabase.rpc('act_hq_report', { p_id: r.id, p_action: action })),
    onSuccess: refresh,
  })
  const reply = useMutation({
    mutationFn: async () => {
      // 金龍本部 writes Japanese; our staff confirm the Japanese translation of their words first
      const g = isHq ? null : await gate.prepare([{ key: 'body', label: t('hqr.reply'), text: text.trim() }])
      unwrap(await supabase.rpc('reply_hq_report', { p_id: r.id, p_body: g?.values.body ?? text.trim(), p_original: g?.originals?.body ?? null }))
    },
    onSuccess: () => {
      setText('')
      void refresh()
    },
  })
  const remove = useMutation({
    mutationFn: async () => unwrap(await supabase.rpc('delete_hq_test_report', { p_id: r.id })),
    onSuccess: () => {
      toast(t('hqr.deleted'))
      void refresh()
      onClose()
    },
  })
  const error = [act.error, reply.error, remove.error, messages.error].find((e) => e && !(e instanceof TranslationCancelled))
  const busy = act.isPending || reply.isPending
  return (
    <Sheet title={`${head.title}（No.${r.report_no}）`} onClose={onClose}>
      <Chips r={r} />
      <div className="rounded-xl bg-surface p-3">
        <p className="text-sm text-muted">{head.from}</p>
        <p className="mt-1 text-[17px] break-words whitespace-pre-wrap">{r.body}</p>
        {!isHq && r.original_text && <p className="mt-1 text-sm break-words whitespace-pre-wrap text-muted">{r.original_text}</p>}
        {!isHq && r.to_role && <Translated text={r.body} />}
      </div>
      {Boolean(record.data?.length) && (
        <Link to={`/incident?tab=wf&open=${r.incident_id}`} className="font-bold text-brand underline">
          {t('hqr.openIncident')} ›
        </Link>
      )}
      {r.status === 'open' &&
        (toConfirm ? (
          <Button disabled={busy || readOnly} onClick={() => act.mutate('confirmed')} className="min-h-14 text-lg">
            ✅ {t('hqr.confirm')}
          </Button>
        ) : (
          <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">⏳ {t(isHq ? 'hqr.msg.waiting' : 'hqr.waiting')}</p>
        ))}
      <ul className="flex flex-col gap-2">
        {(messages.data ?? []).map((m) =>
          m.event ? (
            <li key={m.id} className="text-center text-sm text-muted">
              {m.event === 'confirmed' ? '✅' : m.event === 'closed' ? '🏁' : '🔄'} {t(`hqr.event.${m.event}`, { name: m.author_name })} {stamp(m.created_at)}
            </li>
          ) : (
            <li key={m.id} className={cx('max-w-[85%] rounded-2xl px-3.5 py-2', (m.side === 'hq') === isHq ? 'self-end bg-brand-soft' : 'self-start bg-surface')}>
              <p className="text-xs font-bold text-slate-600">
                {m.side === 'hq' ? `${t('hqr.hq')}・` : ''}
                {m.author_name} <span className="font-normal">{stamp(m.created_at)}</span>
              </p>
              <p className="break-words whitespace-pre-wrap">{m.body}</p>
              {!isHq && m.side === 'hq' && m.body && <Translated text={m.body} />}
              {!isHq && m.original_text && <p className="text-sm break-words whitespace-pre-wrap text-muted">{m.original_text}</p>}
            </li>
          ),
        )}
      </ul>
      {error && <ErrorBox message={errorMessage(error)} />}
      {readOnly ? null : r.status === 'closed' ? (
        <Button variant="secondary" disabled={busy} onClick={() => act.mutate('reopened')}>
          🔄 {t('hqr.reopen')}
        </Button>
      ) : (
        <>
          <TextArea label={t('hqr.reply')} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
          <Button variant={toConfirm && r.status === 'open' ? 'secondary' : 'primary'} disabled={busy || !text.trim()} onClick={() => reply.mutate()}>
            {t('hqr.send')}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => act.mutate('closed')}>
            🏁 {t('hqr.close')}
          </Button>
        </>
      )}
      {isManager && r.is_test && (
        <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          🧪 {t('hqr.deleteTest')}
        </Button>
      )}
      {gate.review}
    </Sheet>
  )
}

/** Filled from a クレーム・事故 record (router state, so its text never gets into the address). */
export interface ReportStart {
  store?: string
  kind?: string
  body?: string
  incident?: string
}

function NewReport({ onDone, start }: { onDone: (id: string | null) => void; start: ReportStart }) {
  const { t } = useTranslation()
  const { isManager } = useAuth()
  const stores = useStores()
  const queryClient = useQueryClient()
  const access = useHqAccess().data
  const gate = useTranslationGate()
  const toast = useToast()
  const [store, setStore] = useState(start.store ?? '')
  const [kind, setKind] = useState<IncidentKind | null>(HQ_KINDS.find((k) => k === start.kind) ?? (start.kind ? 'other' : null))
  const [urgent, setUrgent] = useState(false)
  const [body, setBody] = useState(start.body ?? '')
  const [test, setTest] = useState(false)
  const send = useMutation({
    mutationFn: async () => {
      const g = await gate.prepare([{ key: 'body', label: t('hqr.body'), text: body.trim() }])
      return unwrap<string>(
        await supabase.rpc('send_hq_report', {
          p_store: store, p_kind: kind, p_urgent: urgent, p_body: g.values.body, p_original: g.originals?.body ?? null, p_lang: g.sourceLang, p_incident: start.incident ?? null, p_test: test,
        }),
      )
    },
    onSuccess: (id) => {
      toast(t('hqr.sent'))
      void queryClient.invalidateQueries({ queryKey: ['hq'] })
      onDone(id)
    },
  })
  return (
    <Sheet title={t('hqr.new')} onClose={() => onDone(null)}>
      {access?.receivers === 0 && <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">⚠ {t('hqr.noReceiver')}</p>}
      <Segmented label={t('incident.store')} value={store} onChange={setStore} options={(stores.data ?? []).map((s) => ({ value: s.id, label: storeName(s, currentLocale()) }))} />
      <fieldset>
        <legend className="mb-1.5 text-[15px] font-bold">{t('incident.kind')}</legend>
        <div className="grid grid-cols-2 gap-2">
          {HQ_KINDS.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className={cx('min-h-12 rounded-xl border-[1.5px] px-2 text-left text-[15px] font-bold', kind === k ? 'border-brand bg-brand text-white' : 'border-line bg-white')}>
              {INCIDENT_ICON[k]} {t(`incident.kinds.${k}`)}
            </button>
          ))}
        </div>
      </fieldset>
      <TextArea label={t('hqr.body')} rows={5} value={body} maxLength={1000} onChange={(e) => setBody(e.target.value)} hint={t('hqr.bodyHint')} />
      <Checkbox checked={urgent} onChange={setUrgent}>
        <b className="text-red-700">{t('hqr.urgentCheck')}</b>
      </Checkbox>
      {urgent && <p className="rounded-xl bg-red-50 p-3 font-bold text-red-900">📞 {t('hqr.urgentHint')}</p>}
      {isManager && (
        <Checkbox checked={test} onChange={setTest}>
          🧪 {t('hqr.testCheck')}
        </Checkbox>
      )}
      {send.error && !(send.error instanceof TranslationCancelled) && <ErrorBox message={errorMessage(send.error)} />}
      <Button disabled={!store || !kind || !body.trim() || send.isPending} onClick={() => send.mutate()}>
        📨 {t('hqr.sendToHq')}
      </Button>
      {gate.review}
    </Sheet>
  )
}

/** 本部への連絡: our side sends and follows; 金龍本部 (visitor) confirms and answers. */
export function HqReportsPage() {
  const { t } = useTranslation()
  const me = useMe()
  const { isManager } = useAuth()
  const [params, setParams] = useSearchParams()
  const start = (useLocation().state ?? {}) as ReportStart
  const queryClient = useQueryClient()
  const access = useHqAccess().data
  const q = useHqReports()
  const isHq = me.role === 'visitor'
  const toggle = useMutation({
    mutationFn: async (open: boolean) => unwrap(await supabase.rpc('set_hq_reports_open', { p_open: open })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['hq'] }),
  })
  const rows = q.data ?? []
  const opened = rows.find((r) => r.id === params.get('open'))
  const active = rows.filter((r) => r.status !== 'closed')
  const closed = rows.filter((r) => r.status === 'closed')
  const open = (id: string) => setParams({ open: id })
  return (
    <div className="flex flex-col gap-3">
      <PageTitle title={t(isHq ? 'hqr.titleHq' : 'hqr.title')} subtitle={t(isHq ? 'hqr.subHq' : 'hqr.sub')} />
      {isManager && !isHq && access && (
        <Card className="flex flex-col gap-1 py-2!">
          <Checkbox checked={access.open} onChange={(v) => toggle.mutate(v)}>
            {t('hqr.switch')}
          </Checkbox>
          <p className="text-sm text-muted">{t('hqr.receivers', { accounts: access.accounts, n: access.receivers })}</p>
          {toggle.error && <ErrorBox message={errorMessage(toggle.error)} />}
        </Card>
      )}
      {isHq && <Button onClick={() => setParams({ msg: '1' })}>💬 {t('hqr.msg.new')}</Button>}
      {access?.can_send && <Button onClick={() => setParams({ new: '1' })}>📨 {t('hqr.new')}</Button>}
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox message={errorMessage(q.error)} />
      ) : rows.length === 0 ? (
        <p className="text-muted">{t('hqr.none')}</p>
      ) : (
        <>
          {active.map((r) => (
            <HqReportRow key={r.id} r={r} onOpen={() => open(r.id)} />
          ))}
          {closed.length > 0 && (
            <details>
              <summary className="min-h-11 cursor-pointer py-2 font-bold text-brand">{t('hqr.closedList', { n: closed.length })}</summary>
              <div className="flex flex-col gap-2">
                {closed.map((r) => (
                  <HqReportRow key={r.id} r={r} onOpen={() => open(r.id)} />
                ))}
              </div>
            </details>
          )}
        </>
      )}
      {opened && <Detail key={opened.id} r={opened} onClose={() => setParams({})} />}
      {isHq && params.get('msg') && <NewMessage start={params.get('msg')!} onDone={(id) => setParams(id ? { open: id } : {})} />}
      {params.get('new') && access?.can_send && (
        <NewReport start={start} onDone={(id) => setParams(id ? { open: id } : {})} />
      )}
    </div>
  )
}
