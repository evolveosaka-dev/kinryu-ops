import { useTranslation } from 'react-i18next'
import { useMe } from '../../app/auth'
import { Card } from '../../components/ui'
import { STORE_BY_MARK } from '../../domain/schedule'
import { leadSlotAt, slotRank, telHref, type ShiftLead } from '../../domain/shiftLead'
import { segAt, segNext, STORE_PHONE, type LeadSeg, type StoreLeads } from '../../domain/storeLeads'
import { addDays, formatShortDate } from '../../domain/time'
import type { Shift } from '../../domain/types'
import { cx } from '../../lib/cx'
import { useDayLabel } from '../schedule/style'
import { useShiftLeads } from './data'

/** ホーム: my シフト担当 turns from now to a week ahead (+ red when my phone is missing). */
export function MyLeadHomeCard() {
  const { t } = useTranslation()
  const me = useMe()
  const dayLabel = useDayLabel()
  const now = leadSlotAt(new Date())
  const leads = useShiftLeads(now.businessDate, addDays(now.businessDate, 7))
  const mine = (leads.data ?? []).filter((l) => l.roster_name === me.roster_name && slotRank(l.business_date, l.shift) >= slotRank(now.businessDate, now.shift))
  if (!me.roster_name || mine.length === 0) return null
  const first = mine[0]!
  return (
    <Card className="flex flex-col gap-2 border-2 border-amber-400 bg-amber-50">
      <p className="font-bold text-amber-950">
        👑 {first.is_now ? t('lead.homeNow', { shift: t(`shift.${first.shift}`) }) : t('lead.homeNext', { day: dayLabel(first.business_date), shift: t(`shift.${first.shift}`) })}
      </p>
      <p className="text-sm text-amber-950">{t('lead.homeBody')}</p>
      {mine.length > 1 && (
        <p className="text-sm text-amber-950">
          {t('lead.homeAlso')}：
          {mine
            .slice(1)
            .map((l) => `${formatShortDate(l.business_date)} ${t(`shift.${l.shift}`)}`)
            .join('、')}
        </p>
      )}
    </Card>
  )
}

/** 全店舗シフト: who is シフト担当 of a shift (both stores) + the phone of the store where they work. */
export function LeadLine({ lead, shift }: { lead: ShiftLead | undefined; shift: Shift }) {
  const { t } = useTranslation()
  const phone = lead?.store_mark ? STORE_PHONE[lead.store_mark] : undefined
  return (
    <p className="flex flex-wrap items-center gap-x-2 rounded-lg bg-white/70 px-3 py-1.5 text-sm">
      <span className="font-bold">👑 {t('lead.title')}</span>
      {lead ? (
        <>
          <span className="font-bold">{lead.roster_name}</span>
          {phone && (
            <a href={telHref(phone)} className="font-bold text-brand underline">
              📞 {STORE_BY_MARK[lead.store_mark!]?.short} {phone}
            </a>
          )}
        </>
      ) : (
        <span className="text-muted">{t('lead.none', { shift: t(`shift.${shift}`) })}</span>
      )}
    </p>
  )
}

/** HH:MM from minutes of the business date (25:00 → 1:00). */
const hm = (m: number) => `${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, '0')}`
const segText = (s: LeadSeg) => `${s.name} ${hm(s.from)}–${hm(s.to)}`

/** 全店舗シフト: 責任者 / サブ責任者 of one store × shift, each with their hours (who is on duty when). */
export function StoreLeadLines({ leads, storeMark }: { leads: StoreLeads; storeMark: string }) {
  const { t } = useTranslation()
  const phone = STORE_PHONE[storeMark]
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-white/70 px-3 py-1.5 text-sm">
      {leads.absent ? (
        <p className="font-bold text-red-700">👔 {t('storeLead.absent')}</p>
      ) : (
        <>
          <p className="flex flex-wrap gap-x-2">
            <span className="font-bold">👔 {t('storeLead.chief')}</span>
            <span>{leads.chief.length ? leads.chief.map(segText).join(' → ') : '—'}</span>
          </p>
          <p className="flex flex-wrap gap-x-2">
            <span className="font-bold">🔸 {t('storeLead.sub')}</span>
            <span>{leads.sub.length ? leads.sub.map(segText).join(' → ') : '—'}</span>
          </p>
        </>
      )}
      {phone && (
        <a href={telHref(phone)} className="font-bold text-brand underline">
          📞 {STORE_BY_MARK[storeMark]?.ja} {phone}
        </a>
      )}
    </div>
  )
}

/** Now and the next change for one role (金龍本部 ホーム). */
export function RoleNow({ label, segs, minute }: { label: string; segs: LeadSeg[]; minute: number }) {
  const { t } = useTranslation()
  const cur = segAt(segs, minute)
  const next = segNext(segs, minute)
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span className="w-24 shrink-0 text-sm font-bold">{label}</span>
      <span className={cx('text-lg font-bold', !cur && 'text-muted')}>{cur ? cur.name : '—'}</span>
      {cur && <span className="text-sm text-muted">〜{hm(cur.to)}</span>}
      {next && <span className="text-sm text-slate-700">{t('storeLead.from', { time: hm(next.from), name: next.name })}</span>}
    </p>
  )
}
