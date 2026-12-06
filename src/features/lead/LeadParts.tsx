import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useAuth, useMe } from '../../app/auth'
import { useToast } from '../../components/Toast'
import { Button, Card, ErrorBox, TextInput } from '../../components/ui'
import { isValidPhone, leadSlotAt, normalizePhone, slotRank, telHref, type ShiftLead } from '../../domain/shiftLead'
import { addDays, formatShortDate } from '../../domain/time'
import type { Shift } from '../../domain/types'
import { errorMessage } from '../../lib/format'
import { supabase } from '../../lib/supabase'
import { useDayLabel } from '../schedule/style'
import { useShiftLeads } from './data'

/** May be シフト担当: managers and people with can_lead_shift, if they are on the shift table. */
// eslint-disable-next-line react-refresh/only-export-components
export function useCanLead(): boolean {
  const me = useMe()
  const { isManager } = useAuth()
  return Boolean(me.roster_name) && (isManager || Boolean(me.can_lead_shift))
}

/** 設定: the phone number 金龍社 calls while I am シフト担当. */
export function LeadPhoneCard() {
  const { t } = useTranslation()
  const me = useMe()
  const { refreshProfile } = useAuth()
  const toast = useToast()
  const canLead = useCanLead()
  const [value, setValue] = useState(me.lead_phone ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!canLead) return null
  const phone = normalizePhone(value)
  const valid = phone !== null && isValidPhone(phone)

  const save = async () => {
    setBusy(true)
    setError(null)
    const { error: e } = await supabase.from('profiles').update({ lead_phone: phone }).eq('id', me.id)
    setBusy(false)
    if (e) return setError(/lead_phone needed/.test(e.message) ? t('lead.phoneNeeded') : errorMessage(e))
    toast(t('profile.saved'))
    void refreshProfile()
  }

  return (
    <Card className={me.lead_phone ? 'flex flex-col gap-3' : 'flex flex-col gap-3 border-2 border-red-300'}>
      <h2 className="font-bold">👑 {t('lead.phoneTitle')}</h2>
      <p className="text-sm text-slate-700">{t('lead.phoneBody')}</p>
      <TextInput
        label={t('lead.phoneLabel')}
        hint={t('lead.phoneHint')}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        error={value.trim() && !valid ? t('lead.phoneInvalid') : null}
      />
      {error && <ErrorBox message={error} />}
      <Button onClick={save} disabled={busy || !valid || phone === me.lead_phone}>
        {t('action.save')}
      </Button>
    </Card>
  )
}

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
      {!me.lead_phone && (
        <Link to="/profile" className="rounded-xl bg-red-600 px-3 py-2 text-center font-bold text-white">
          📞 {t('lead.homeNoPhone')}
        </Link>
      )}
    </Card>
  )
}

/** 全店舗シフト: who is シフト担当 of a shift (both stores). */
export function LeadLine({ lead, shift }: { lead: ShiftLead | undefined; shift: Shift }) {
  const { t } = useTranslation()
  return (
    <p className="flex flex-wrap items-center gap-x-2 rounded-lg bg-white/70 px-3 py-1.5 text-sm">
      <span className="font-bold">👑 {t('lead.title')}</span>
      {lead ? (
        <>
          <span className="font-bold">{lead.roster_name}</span>
          {lead.phone && (
            <a href={telHref(lead.phone)} className="font-bold text-brand underline">
              📞 {lead.phone}
            </a>
          )}
        </>
      ) : (
        <span className="text-muted">{t('lead.none', { shift: t(`shift.${shift}`) })}</span>
      )}
    </p>
  )
}
