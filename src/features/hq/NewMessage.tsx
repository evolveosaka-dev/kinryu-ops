import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet } from '../../components/Sheet'
import { useToast } from '../../components/Toast'
import { Button, ErrorBox, Spinner, TextArea } from '../../components/ui'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useDayLabel } from '../schedule/style'
import { useHqTargets } from './reportData'

const TO = ['now', 'next', 'manager'] as const
type To = (typeof TO)[number]

/** 金龍本部 writes to the 責任者 of this / the next shift or to all 管理者 instead of calling. */
export function NewMessage({ start, onDone }: { start: string; onDone: (id: string | null) => void }) {
  const { t } = useTranslation()
  const dayLabel = useDayLabel()
  const toast = useToast()
  const queryClient = useQueryClient()
  const q = useHqTargets()
  const [to, setTo] = useState<To | null>(TO.find((x) => x === start) ?? null)
  const [body, setBody] = useState('')
  const x = q.data
  const slot = to === 'now' || to === 'next' ? x?.[to] : undefined
  const send = useMutation({
    mutationFn: async () =>
      unwrap<string>(await supabase.rpc('send_hq_message', { p_to: to === 'manager' ? 'manager' : 'lead', p_body: body.trim(), p_date: slot?.date ?? null, p_shift: slot?.shift ?? null })),
    onSuccess: (id) => {
      toast(t('hqr.msg.sent'))
      void queryClient.invalidateQueries({ queryKey: ['hq'] })
      onDone(id)
    },
    onError: () => void q.refetch(),
  })
  const error = send.error && errorMessage(send.error)
  const note = !x || !to ? null
    : x.test ? `🧪 ${t('hqr.msg.testNote')}`
    : slot && !slot.name ? null
    : slot?.push ? null
    : x.managers_push === 0 ? `⚠ ${t('hqr.msg.noPushManagers')}`
    : slot ? `⚠ ${t(slot.account ? 'hqr.msg.noPush' : 'hqr.msg.noAccount')}`
    : null
  return (
    <Sheet title={t('hqr.msg.new')} onClose={() => onDone(null)}>
      {q.error ? (
        <ErrorBox message={errorMessage(q.error)} />
      ) : !x ? (
        <Spinner />
      ) : (
        <>
          <fieldset>
            <legend className="mb-1.5 text-[15px] font-bold">{t('hqr.msg.to')}</legend>
            <div className="flex flex-col gap-2">
              {TO.map((k) => {
                const s = k === 'manager' ? null : x[k]
                const nobody = s ? !s.name : x.managers === 0
                return (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={to === k}
                    disabled={nobody}
                    onClick={() => setTo(k)}
                    className={cx('min-h-14 rounded-xl border-[1.5px] px-3.5 py-2 text-left disabled:opacity-60', to === k ? 'border-brand bg-brand text-white' : 'border-line bg-white')}
                  >
                    <span className="block text-sm">
                      {k === 'manager' ? `👥 ${t('hqr.msg.optManager')}` : `👔 ${t(k === 'now' ? 'hqr.msg.optNow' : 'hqr.msg.optNext')}・${dayLabel(s!.date)} ${t(`shift.${s!.shift}`)}`}
                    </span>
                    <span className="block text-[17px] font-bold">{s ? (s.name ?? t('hqr.msg.nobody')) : t('hqr.msg.people', { n: x.managers })}</span>
                  </button>
                )
              })}
            </div>
          </fieldset>
          {note && <p className={cx('rounded-xl p-3 font-bold', x.test ? 'bg-violet-100 text-violet-900' : 'bg-amber-50 text-amber-950')}>{note}</p>}
          <TextArea label={t('hqr.msg.body')} rows={5} value={body} maxLength={1000} onChange={(e) => setBody(e.target.value)} hint={t('hqr.msg.visible')} />
          {error && <ErrorBox message={/shift_changed|no_lead/.test(send.error!.message) ? t('hqr.msg.changed') : error} />}
          <Button disabled={!to || (slot !== undefined && !slot.name) || !body.trim() || send.isPending} onClick={() => send.mutate()}>
            💬 {t('hqr.send')}
          </Button>
        </>
      )}
    </Sheet>
  )
}
