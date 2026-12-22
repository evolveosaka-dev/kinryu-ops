import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { useMe } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { ErrorBox } from '../../components/ui'
import { STORE_BY_MARK } from '../../domain/schedule'
import { leadSlotAt, telHref } from '../../domain/shiftLead'
import { hm, LEAD_STORES, minuteNow, segAt, segNext, shiftDuty, STORE_PHONE, type StoreSeg } from '../../domain/storeLeads'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { useOpenDm } from '../chat/data'
import { ManualMark, span } from './LeadParts'
import { useStoreLeads } from './data'

export interface Contact {
  seg: StoreSeg
  store: string
}

/** Who to contact: the store phone where the person works now, or a 1-to-1 message in the app. */
export function ContactSheet({ c, onClose }: { c: Contact; onClose: () => void }) {
  const { t } = useTranslation()
  const me = useMe()
  const navigate = useNavigate()
  const open = useOpenDm()
  // not in the shift table then (e.g. a 管理者 chosen for the shift): own phone; working at a store: the store
  const own = c.seg.phone ?? null
  const phone = own ?? STORE_PHONE[c.store]
  const store = STORE_BY_MARK[c.store]?.ja
  const isMe = c.seg.profileId === me.id
  return (
    <Sheet title={`${c.seg.role === 'chief' ? '👔' : '🔸'} ${c.seg.name}`} onClose={onClose}>
      <p className="text-[17px]">
        <b>{t(c.seg.role === 'chief' ? 'storeLead.chiefBoth' : 'storeLead.sub')}</b>
        {c.seg.manual && <ManualMark />}
        <span className="block text-muted">
          {store} ・ {span(c.seg)}
        </span>
      </p>
      {isMe && <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">{t('storeLead.contact.isMe')}</p>}
      {phone && (
        <a href={telHref(phone)} className="flex min-h-13 items-center justify-center gap-2 rounded-xl bg-brand text-[17px] font-bold text-white hover:bg-brand-dark">
          📞 {own ? t('storeLead.contact.callPerson', { name: c.seg.name }) : t('storeLead.contact.callStore', { store })}
          <span className="font-normal">{phone}</span>
        </a>
      )}
      {c.seg.profileId && !isMe && (
        <button
          type="button"
          disabled={open.isPending}
          onClick={() => open.mutate(c.seg.profileId!, { onSuccess: (id) => navigate(`/chat/${id}`) })}
          className="flex min-h-13 items-center justify-center gap-2 rounded-xl border-[1.5px] border-brand bg-white text-[17px] font-bold text-brand-dark hover:bg-brand-soft"
        >
          💬 {t('storeLead.contact.message')}
        </button>
      )}
      {!c.seg.profileId && <p className="text-sm text-slate-700">{t('storeLead.contact.noAccount')}</p>}
      {open.error && <ErrorBox message={errorMessage(open.error)} />}
      <p className="text-sm text-slate-700">{t('storeLead.contact.hint')}</p>
    </Sheet>
  )
}

/** 今のシフト: both stores with who runs them now (責任者 / サブ責任者), tap to call or message. */
export function StoresNowLeads() {
  const { t } = useTranslation()
  const now = leadSlotAt(new Date())
  const rows = useStoreLeads(now.businessDate, now.businessDate, { refetchMinutes: 5 }).data
  const [contact, setContact] = useState<Contact | null>(null)
  if (!rows) return null
  const duty = shiftDuty(rows, now.businessDate, now.shift)
  const minute = minuteNow(now.businessDate)
  return (
    <div className="mt-3 flex flex-col gap-2">
      <p className="text-sm font-bold text-slate-700">
        👔 {t('storeLead.nowTitle')} <span className="font-normal">（{t(`shift.${now.shift}`)}）</span>
      </p>
      {LEAD_STORES.map((mark) => {
        const segs = duty.stores[mark] ?? []
        const cur = segAt(segs, minute)
        const next = segNext(segs, minute)
        const phone = STORE_PHONE[mark]
        return (
          <div key={mark} className={cx('rounded-xl border p-2.5', cur?.name ? 'border-line bg-white' : 'border-red-300 bg-red-50')}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold">🏠 {STORE_BY_MARK[mark]?.ja}</span>
              {phone && (
                <a href={telHref(phone)} className="flex min-h-10 items-center rounded-lg bg-brand-soft px-3 text-sm font-bold text-brand-dark" aria-label={t('storeLead.contact.callStore', { store: STORE_BY_MARK[mark]?.ja })}>
                  📞 {phone}
                </a>
              )}
            </div>
            {cur?.name ? (
              <button type="button" onClick={() => setContact({ seg: cur, store: mark })} className="mt-1.5 flex min-h-12 w-full items-center gap-2 rounded-lg bg-surface px-2.5 text-left hover:bg-brand-soft">
                <span aria-hidden className="text-xl">
                  {cur.role === 'chief' ? '👔' : '🔸'}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-xs font-bold text-slate-600">
                    {t(cur.role === 'chief' ? 'storeLead.chief' : 'storeLead.sub')}
                    {cur.manual && <ManualMark />}
                  </span>
                  <span className="text-[17px] font-bold">
                    {cur.name} <span className="text-sm font-normal text-muted">〜{hm(cur.to)}</span>
                  </span>
                </span>
                <span className="text-sm font-bold text-brand">{t('storeLead.contact.tap')} ›</span>
              </button>
            ) : (
              <p className="mt-1.5 font-bold text-red-700">{t('storeLead.absentShort')}</p>
            )}
            {next && (
              <p className="mt-1 text-sm text-slate-700">
                {t('storeLead.from', { time: hm(next.from), name: next.name ?? t('storeLead.absentShort') })}
              </p>
            )}
          </div>
        )
      })}
      {contact && <ContactSheet c={contact} onClose={() => setContact(null)} />}
    </div>
  )
}
