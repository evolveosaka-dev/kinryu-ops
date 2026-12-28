import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMe } from '../../app/auth'
import { Button, Card, ErrorBox } from '../../components/ui'
import { leadSlotAt, telHref } from '../../domain/shiftLead'
import { minuteNow, segAt, shiftDuty } from '../../domain/storeLeads'
import { formatTokyoTime, tokyoParts } from '../../domain/time'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { ContactSheet, type Contact } from '../lead/LeadNow'
import { useStoreLeads } from '../lead/data'
import { useDayLabel } from '../schedule/style'
import { useHqNow, useHqOpenCall, type HqCall, type HqNowRow, type HqResult } from './data'

const linkClass = 'flex min-h-12 flex-1 items-center justify-center rounded-xl px-2 text-[16px] font-bold whitespace-nowrap'

/** 今の責任者に連絡する: staff report to the 責任者, who calls 本部. */
function AskLead() {
  const { t } = useTranslation()
  const slot = leadSlotAt(new Date())
  const rows = useStoreLeads(slot.businessDate, slot.businessDate, { refetchMinutes: 5 }).data
  const [contact, setContact] = useState<Contact | null>(null)
  const head = rows && segAt(shiftDuty(rows, slot.businessDate, slot.shift).chief, minuteNow(slot.businessDate))
  return (
    <>
      <div className="rounded-xl bg-amber-50 p-3 text-amber-950">
        <p className="font-bold">{t('hq.askLead')}</p>
        <p className="text-sm">{t('hq.askLeadSub')}</p>
      </div>
      {head?.name && head.store && (
        <Button variant="secondary" onClick={() => setContact({ seg: { ...head, role: 'chief' }, store: head.store! })}>
          👔 {t('hq.askLeadButton')}
        </Button>
      )}
      {contact && <ContactSheet c={contact} onClose={() => setContact(null)} />}
    </>
  )
}

/** 話せましたか？ after a tap on 電話 / LINE; no answer → the 予備 person. */
function AfterCall({ call, backups, onCall, onClose }: { call: HqCall; backups: HqNowRow[]; onCall: (r: HqNowRow, how: 'phone' | 'line') => void; onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const answer = async (result: HqResult) => {
    setBusy(true)
    setError(null)
    try {
      unwrap(await supabase.rpc('set_hq_call_result', { p_id: call.id, p_result: result }))
      void queryClient.invalidateQueries({ queryKey: ['hq'] })
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const phone = call.method === 'phone'
  const others = backups.filter((b) => b.phone && b.contact_id !== call.contact_id)
  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end justify-center bg-black/50">
      <div className="flex max-h-dvh w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-t-3xl bg-white p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <h2 className="text-[20px] font-bold">{t(phone ? 'hq.askPhone' : 'hq.askLine', { name: call.contact_name })}</h2>
        <p className="text-muted">{t(phone ? 'hq.calledAt' : 'hq.sentAt', { time: formatTokyoTime(new Date(call.at)) })}</p>
        <Button disabled={busy} onClick={() => void answer(phone ? 'reached' : 'sent')}>
          ✅ {t(phone ? 'hq.result.reached' : 'hq.result.sent')}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void answer(phone ? 'no_answer' : 'not_sent')}>
          ❌ {t(phone ? 'hq.result.no_answer' : 'hq.result.not_sent')}
        </Button>
        {phone && others.length > 0 && (
          <div className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 text-amber-950">
            <p className="font-bold">{t('hq.thenBackup')}</p>
            {others.map((b) => (
              <Button
                key={b.contact_id}
                disabled={busy}
                onClick={() => {
                  void answer('no_answer')
                  onCall(b, 'phone')
                }}
              >
                📞 {t('hq.callName', { name: b.name })}
              </Button>
            ))}
          </div>
        )}
        {error && <ErrorBox message={error} />}
        <button type="button" onClick={onClose} className="min-h-11 font-bold text-muted">
          {t('hq.later')}
        </button>
      </div>
    </div>
  )
}

/** ホーム: 本部の連絡先 — who answers at 金龍本部 now and next. Hidden while no contact is registered. */
export function HqNowCard() {
  const { t } = useTranslation()
  const me = useMe()
  const dayLabel = useDayLabel()
  const queryClient = useQueryClient()
  const rows = useHqNow().data ?? []
  const canCall = rows.some((r) => r.can_call)
  const open = useHqOpenCall(canCall, me.id).data?.[0]
  const [closed, setClosed] = useState<string | null>(null)
  if (rows.length === 0) return null

  const now = rows.find((r) => r.kind === 'now')
  const next = rows.find((r) => r.kind === 'next')
  const backups = rows.filter((r) => r.kind === 'backup')

  const call = async (r: HqNowRow, how: 'phone' | 'line') => {
    // the call itself must work even when the log cannot be written (no signal for data etc.)
    try {
      await supabase.rpc('log_hq_call', { p_contact: r.contact_id, p_method: how })
      void queryClient.invalidateQueries({ queryKey: ['hq'] })
    } catch {
      /* call anyway */
    }
    window.location.assign(how === 'phone' ? telHref(r.phone!) : `https://line.me/R/share?text=${encodeURIComponent(`【金龍ラーメン】${me.display_name || me.full_name}です。\n${r.name}さんにご相談があります。\n`)}`)
  }
  const when = (r: HqNowRow) => {
    // the date only when it changes (today → nothing)
    let shown = tokyoParts(new Date()).date
    const at = (iso: string) => {
      const d = new Date(iso)
      const date = tokyoParts(d).date
      const day = date === shown ? '' : `${dayLabel(date)} `
      shown = date
      return day + formatTokyoTime(d)
    }
    const from = r.starts_at ? at(r.starts_at) : ''
    return `${from}〜${r.ends_at ? at(r.ends_at) : ''}`
  }
  const buttons = (r: HqNowRow, main: boolean) =>
    r.can_call && (r.phone || r.line_ok) ? (
      <div className="flex gap-2">
        {r.phone && (
          <button type="button" onClick={() => void call(r, 'phone')} className={cx(linkClass, 'flex-[2]', main ? 'bg-brand text-white hover:bg-brand-dark' : 'border-[1.5px] border-brand bg-white text-brand')}>
            📞 {r.phone}
          </button>
        )}
        {r.line_ok && (
          <button type="button" onClick={() => void call(r, 'line')} className={cx(linkClass, 'border-[1.5px] border-brand bg-white text-brand')}>
            💬 LINE
          </button>
        )}
      </div>
    ) : null
  const block = (r: HqNowRow, main: boolean) => (
    <div className={cx('rounded-xl p-3', main ? 'bg-brand-soft' : 'bg-surface')}>
      <p className="flex flex-wrap justify-between gap-x-2 text-sm">
        <span className={cx('font-bold', main ? 'text-brand' : 'text-slate-600')}>
          {t(main ? 'hq.now' : 'hq.next')}
          {r.from_backup && r.name && `（${t('hq.backup')}）`}
        </span>
        {(r.starts_at || r.ends_at) && <span className="text-muted">{when(r)}</span>}
      </p>
      {r.name ? (
        <p className="text-[20px] font-bold">
          {t('hq.san', { name: r.name })}
          {r.job && <span className="ml-2 text-sm font-normal text-muted">{r.job}</span>}
        </p>
      ) : (
        <p className="font-bold text-red-700">{t('hq.nobody')}</p>
      )}
    </div>
  )

  return (
    <Card className={cx('flex flex-col gap-3', canCall && 'border-brand')}>
      <h2 className="text-[17px] font-bold">☎️ {t('hq.title')}</h2>
      {now && block(now, true)}
      {now && buttons(now, true)}
      {next && block(next, false)}
      {next && buttons(next, false)}
      {canCall && backups.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 text-amber-950">
          <p className="text-sm font-bold">{t('hq.ifNoAnswer')}</p>
          {backups.map((b) => (
            <div key={b.contact_id} className="flex items-center justify-between gap-2">
              <span className="font-bold">
                {t('hq.san', { name: b.name })}（{t('hq.backup')}）
              </span>
              {b.phone && (
                <button type="button" onClick={() => void call(b, 'phone')} className="min-h-11 shrink-0 rounded-lg bg-white px-3 font-bold text-brand">
                  📞 {t('hq.call')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {!canCall && <AskLead />}
      {open && open.id !== closed && <AfterCall key={open.id} call={open} backups={now?.from_backup ? [now, ...backups] : backups} onCall={(r, how) => void call(r, how)} onClose={() => setClosed(open.id)} />}
    </Card>
  )
}
