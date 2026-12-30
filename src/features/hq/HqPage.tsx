import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { Button, Checkbox, ErrorBox, PageTitle, Spinner, TextInput } from '../../components/ui'
import { isValidPhone, normalizePhone } from '../../domain/shiftLead'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { ManagerTabs } from '../manager/ManagerTabs'
import { useHqCalls, useHqContacts, type HqContact } from './data'
import { HqSchedule } from './HqSchedule'
import { stamp, useSaved } from './saved'

const BLANK = { id: null as string | null, name: '', job: '', phone: '', line_ok: false, consent: false, is_backup: false, active: true }

function ContactForm({ c, onClose }: { c: HqContact | null; onClose: () => void }) {
  const { t } = useTranslation('manager')
  const [d, setD] = useState(c ? { ...BLANK, ...c, job: c.job ?? '', phone: c.phone ?? '' } : BLANK)
  const saved = useSaved(onClose)
  const phone = normalizePhone(d.phone)
  const phoneBad = phone !== null && !isValidPhone(phone)
  const needConsent = phone !== null && !d.consent
  const save = useMutation({
    mutationFn: async () =>
      unwrap(
        await supabase.rpc('save_hq_contact', {
          p_id: d.id, p_name: d.name, p_job: d.job, p_phone: phone, p_line_ok: d.line_ok, p_consent: d.consent, p_is_backup: d.is_backup, p_active: d.active,
        }),
      ),
    onSuccess: saved,
  })
  return (
    <Sheet title={c ? t('hq.editPerson', { name: c.name }) : t('hq.addPerson')} onClose={onClose}>
      <TextInput label={t('hq.name')} value={d.name} maxLength={50} onChange={(e) => setD({ ...d, name: e.target.value })} hint={t('hq.nameHint')} />
      <TextInput label={t('hq.job')} value={d.job} maxLength={100} onChange={(e) => setD({ ...d, job: e.target.value })} />
      <TextInput label={t('hq.phone')} type="tel" inputMode="tel" value={d.phone} onChange={(e) => setD({ ...d, phone: e.target.value })} error={phoneBad ? t('hq.phoneBad') : null} />
      <Checkbox checked={d.consent} onChange={(v) => setD({ ...d, consent: v })}>
        {t('hq.consent')}
      </Checkbox>
      <p className="rounded-xl bg-surface p-3 text-sm">{t('hq.consentHint')}</p>
      {needConsent && <p className="text-sm font-bold text-red-700">{t('hq.needConsent')}</p>}
      <Checkbox checked={d.line_ok} onChange={(v) => setD({ ...d, line_ok: v })}>
        {t('hq.lineOk')}
      </Checkbox>
      <Checkbox checked={d.is_backup} onChange={(v) => setD({ ...d, is_backup: v })}>
        {t('hq.isBackup')}
      </Checkbox>
      <Checkbox checked={d.active} onChange={(v) => setD({ ...d, active: v })}>
        {t('hq.active')}
      </Checkbox>
      {save.error && <ErrorBox message={errorMessage(save.error)} />}
      <Button disabled={!d.name.trim() || phoneBad || needConsent || save.isPending} onClick={() => save.mutate()}>
        {t('hq.save')}
      </Button>
      {c && <p className="text-center text-xs text-muted">{t('hq.changed', { name: c.changed_by, at: stamp(c.updated_at) })}</p>}
    </Sheet>
  )
}

function People({ people }: { people: HqContact[] }) {
  const { t } = useTranslation('manager')
  const [edit, setEdit] = useState<HqContact | 'new' | null>(null)
  return (
    <>
      {people.map((p) => (
        <button key={p.id} type="button" onClick={() => setEdit(p)} className={cx('flex items-center justify-between gap-2 rounded-2xl border border-line bg-white p-4 text-left hover:bg-surface', !p.active && 'opacity-60')}>
          <span className="min-w-0">
            <span className="text-[17px] font-bold">{p.name}</span>
            {p.is_backup && <span className="ml-2 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">{t('hq.backup')}</span>}
            {!p.active && <span className="ml-2 text-xs font-bold text-muted">{t('hq.inactive')}</span>}
            <span className="block text-sm text-muted">{[p.job, p.phone ?? t('hq.noPhone'), p.line_ok && 'LINE'].filter(Boolean).join('・')}</span>
          </span>
          <span className="shrink-0 font-bold text-brand">{t('hq.edit')} ›</span>
        </button>
      ))}
      <Button variant="secondary" onClick={() => setEdit('new')}>
        ＋ {t('hq.addPerson')}
      </Button>
      {edit && <ContactForm c={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </>
  )
}

function Calls() {
  const { t } = useTranslation('manager')
  const tc = useTranslation().t
  const q = useHqCalls()
  if (q.error) return <ErrorBox message={errorMessage(q.error)} />
  if (!q.data) return <Spinner />
  if (q.data.length === 0) return <p className="text-muted">{t('hq.noCalls')}</p>
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-white">
      {q.data.map((l) => (
        <li key={l.id} className="px-3 py-2.5">
          {l.method === 'phone' ? '📞' : '💬'} <b>{stamp(l.at)}</b> {l.user_name} → {l.contact_name}
          <span className={cx('block text-sm', l.result === 'no_answer' ? 'font-bold text-red-700' : 'text-muted')}>{l.result ? tc(`hq.result.${l.result}`) : t('hq.noResult')}</span>
        </li>
      ))}
    </ul>
  )
}

/** 本部の担当: schedule, people, calls. For 管理者 (設定) and 金龍本部 accounts (own tab). */
export function HqPage() {
  const { t } = useTranslation('manager')
  const { isManager, profile } = useAuth()
  const [tab, setTab] = useState<'plan' | 'people' | 'calls'>('plan')
  const people = useHqContacts()
  return (
    <div className="flex flex-col gap-3">
      {isManager && <ManagerTabs />}
      <PageTitle title={t('hq.title')} subtitle={t(`hq.sub.${tab}`)} />
      {/* a test account sees and edits its own set only (is_test, migration 20261228000007) */}
      {profile?.is_test_account && <p className="rounded-xl bg-violet-100 p-3 font-bold text-violet-900">{t('users.testBadge')}</p>}
      <div role="tablist" className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200 p-1">
        {(['plan', 'people', 'calls'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cx('min-h-11 rounded-lg px-1 text-[15px] font-bold', tab === k ? 'bg-white text-brand' : 'text-slate-600')}>
            {t(`hq.tab.${k}`)}
          </button>
        ))}
      </div>
      {people.error ? <ErrorBox message={errorMessage(people.error)} /> : !people.data ? <Spinner /> : tab === 'plan' ? <HqSchedule people={people.data} /> : tab === 'people' ? <People people={people.data} /> : <Calls />}
    </div>
  )
}
