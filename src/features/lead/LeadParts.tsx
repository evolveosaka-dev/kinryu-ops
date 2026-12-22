import { useTranslation } from 'react-i18next'
import { useMe } from '../../app/auth'
import { Card } from '../../components/ui'
import { STORE_BY_MARK } from '../../domain/schedule'
import { leadSlotAt, slotRank, slotsBetween, telHref } from '../../domain/shiftLead'
import { hm, minuteNow, segAt, segNext, shiftDuty, STORE_PHONE, type ChiefSeg, type ShiftDuty, type StoreSeg } from '../../domain/storeLeads'
import { addDays } from '../../domain/time'
import { cx } from '../../lib/cx'
import { useDayLabel } from '../schedule/style'
import { useStoreLeads } from './data'

/** 管理者が選んだ (lead_overrides) */
export function ManualMark() {
  const { t } = useTranslation()
  return <span className="ml-1 rounded bg-violet-100 px-1.5 text-xs font-bold text-violet-900">✋ {t('storeLead.manual')}</span>
}

// eslint-disable-next-line react-refresh/only-export-components
export const span = (s: { from: number; to: number }) => `${hm(s.from)}–${hm(s.to)}`
const storeShort = (mark: string | null) => (mark ? (STORE_BY_MARK[mark]?.short ?? mark) : '')

export function ChiefText({ s }: { s: ChiefSeg }) {
  const { t } = useTranslation()
  if (!s.name) return <span className="font-bold text-red-700">{t('storeLead.absentAt', { time: span(s) })}</span>
  return (
    <span>
      <b>{s.name}</b> {span(s)}（{storeShort(s.store)}）{s.acting && <span className="text-xs text-amber-800"> {t('storeLead.acting')}</span>}
      {s.manual && <ManualMark />}
    </span>
  )
}

export function StoreText({ s }: { s: StoreSeg }) {
  const { t } = useTranslation()
  if (!s.name) return <span className="font-bold text-red-700">{t('storeLead.absentAt', { time: span(s) })}</span>
  return (
    <span>
      {s.role === 'chief' ? '👔' : '🔸'} <b>{s.name}</b> {span(s)}
      <span className="text-xs text-slate-600">（{t(s.role === 'chief' ? 'storeLead.chief' : 'storeLead.sub')}）</span>
      {s.manual && <ManualMark />}
    </span>
  )
}

const joined = <T,>(items: T[], render: (x: T, i: number) => React.ReactNode) =>
  items.map((x, i) => (
    <span key={i}>
      {i > 0 && ' → '}
      {render(x, i)}
    </span>
  ))

/** 全店舗シフト: the 責任者 of both stores + who runs this store (👔 責任者 / 🔸 サブ責任者 / 不在) + store phone. */
export function ShiftDutyLines({ duty, storeMark }: { duty: ShiftDuty; storeMark: string }) {
  const { t } = useTranslation()
  const phone = STORE_PHONE[storeMark]
  const here = duty.stores[storeMark] ?? []
  return (
    <div className={cx('flex flex-col gap-0.5 rounded-lg px-3 py-1.5 text-sm', duty.missing ? 'border border-red-300 bg-red-50' : 'bg-white/70')}>
      <p className="flex flex-wrap gap-x-1">
        <span className="font-bold">👔 {t('storeLead.chiefBoth')}：</span>
        {joined(duty.chief, (s) => <ChiefText s={s} />)}
      </p>
      <p className="flex flex-wrap gap-x-1">
        <span className="font-bold">🏠 {STORE_BY_MARK[storeMark]?.short}：</span>
        {joined(here, (s) => <StoreText s={s} />)}
      </p>
      {phone && (
        <a href={telHref(phone)} className="font-bold text-brand underline">
          📞 {STORE_BY_MARK[storeMark]?.ja} {phone}
        </a>
      )}
    </div>
  )
}

/** Now and the next change of one list of parts (金龍本部 ホーム). */
export function RoleNow<T extends { from: number; to: number; name: string | null }>({ label, segs, minute, extra }: { label: string; segs: T[]; minute: number; extra?: (s: T) => string }) {
  const { t } = useTranslation()
  const cur = segAt(segs, minute)
  const next = segNext(segs, minute)
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span className="min-w-24 shrink-0 text-sm font-bold whitespace-nowrap">{label}</span>
      {cur?.name ? (
        <>
          <span className="text-lg font-bold">{cur.name}</span>
          {extra && <span className="text-sm">{extra(cur)}</span>}
          <span className="text-sm text-muted">〜{hm(cur.to)}</span>
        </>
      ) : (
        <span className="text-lg font-bold text-red-700">{t('storeLead.absentShort')}</span>
      )}
      {next && <span className="text-sm text-slate-700">{t('storeLead.from', { time: hm(next.from), name: next.name ?? t('storeLead.absentShort') })}</span>}
    </p>
  )
}

/** ホーム (staff): my next 責任者 / サブ責任者 turn from now to a week ahead. */
export function MyDutyHomeCard() {
  const { t } = useTranslation()
  const me = useMe()
  const dayLabel = useDayLabel()
  const now = leadSlotAt(new Date())
  const rows = useStoreLeads(now.businessDate, addDays(now.businessDate, 7)).data
  if (!me.roster_name || !rows) return null
  const minute = minuteNow(now.businessDate)
  for (const slot of slotsBetween(now.businessDate, addDays(now.businessDate, 7))) {
    if (slotRank(slot.businessDate, slot.shift) < slotRank(now.businessDate, now.shift)) continue
    const duty = shiftDuty(rows, slot.businessDate, slot.shift)
    const isNow = slot.businessDate === now.businessDate && slot.shift === now.shift
    for (const [mark, segs] of Object.entries(duty.stores)) {
      const mine = segs.find((s) => s.name === me.roster_name && (!isNow || s.to > minute))
      if (!mine) continue
      const active = isNow && mine.from <= minute
      const vars = { day: dayLabel(slot.businessDate), shift: t(`shift.${slot.shift}`), time: span(mine), store: STORE_BY_MARK[mark]?.ja }
      const key = `storeLead.home${mine.role === 'chief' ? 'Chief' : 'Sub'}${active ? 'Now' : 'Next'}`
      return (
        <Card className="flex flex-col gap-1 border-2 border-amber-400 bg-amber-50">
          <p className="font-bold text-amber-950">
            {mine.role === 'chief' ? '👔' : '🔸'} {t(key, vars)}
          </p>
          <p className="text-sm text-amber-950">{t(mine.role === 'chief' ? 'storeLead.homeChiefBody' : 'storeLead.homeSubBody')}</p>
        </Card>
      )
    }
  }
  return null
}
