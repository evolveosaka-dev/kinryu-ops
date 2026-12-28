import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useMe } from '../../app/auth'
import { Card } from '../../components/ui'
import { INCIDENT_ICON, type IncidentKind } from '../../domain/incident'
import { STORE_BY_MARK } from '../../domain/schedule'
import { formatTokyoTime } from '../../domain/time'
import type { Shift } from '../../domain/types'
import { currentLocale } from '../../i18n'
import { storeName } from '../../lib/format'
import { unwrap, useStores } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useHqAccess, useHqReports } from '../hq/reportData'

interface LeadChange {
  id: string
  name: string
  kind: 'absence' | 'late' | 'early_leave'
  store_mark: string
  start_min: number
  end_min: number
  late_min: number | null
  leave_min: number | null
  status: 'open' | 'approved'
  cover: string | null
}

interface LeadIncident {
  id: string
  kind: IncidentKind
  store_id: string
  occurred_at: string
  description: string
  action: string | null
  reporter: string
}

interface LeadShiftInfo {
  now?: { date: string; shift: Shift; changes: LeadChange[]; incidents: LeadIncident[] }
  next?: { date: string; shift: Shift; changes: LeadChange[] }
}

const hm = (m: number) => `${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, '0')}`

function Changes({ rows }: { rows: LeadChange[] }) {
  const { t } = useTranslation()
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((c) => (
        <li key={c.id} className="rounded-xl bg-white px-3 py-2">
          <p className="font-bold">
            🙋 {c.name}：{t(`leadShift.kind.${c.kind}`, { n: c.late_min ?? 0, time: c.leave_min === null ? '' : hm(c.leave_min) })}
          </p>
          <p className="text-sm text-slate-700">
            {STORE_BY_MARK[c.store_mark]?.ja ?? c.store_mark} {hm(c.start_min)}〜{hm(c.end_min)}・{t(`leadShift.status.${c.status}`)}
            {c.cover && `・${t('leadShift.cover', { name: c.cover })}`}
          </p>
        </li>
      ))}
    </ul>
  )
}

/** ホーム of the 責任者 / サブ責任者 on duty: who is missing and what happened in this shift. Nothing for everybody else. */
export function LeadShiftCard() {
  const { t } = useTranslation()
  const me = useMe()
  const stores = useStores()
  const canSend = useHqAccess().data?.can_send ?? false
  const sent = useHqReports().data ?? []
  const info = useQuery({
    queryKey: ['lead_shift_info', me.id],
    refetchInterval: 60 * 1000,
    queryFn: async () => unwrap<LeadShiftInfo | null>(await supabase.rpc('lead_shift_info')),
  }).data
  const now = info?.now
  const next = info?.next?.changes.length ? info.next : undefined
  if (!now && !next) return null
  return (
    <Card className="flex flex-col gap-3 border-2 border-amber-400! bg-amber-50!">
      {now && (
        <>
          <h2 className="text-[17px] font-bold text-amber-950">📋 {t('leadShift.title', { shift: t(`shift.${now.shift}`) })}</h2>
          {now.changes.length === 0 && now.incidents.length === 0 && <p className="text-amber-950">✅ {t('leadShift.none')}</p>}
          {now.changes.length > 0 && <Changes rows={now.changes} />}
          {now.incidents.map((i) => {
            const report = sent.find((r) => r.incident_id === i.id)
            const link = 'flex min-h-11 items-center justify-center rounded-xl border-[1.5px] border-brand bg-white font-bold text-brand'
            return (
              <div key={i.id} className="flex flex-col gap-1.5 rounded-xl bg-white px-3 py-2">
                <p className="font-bold">
                  {INCIDENT_ICON[i.kind]} {t(`incident.kinds.${i.kind}`)}
                </p>
                <p className="break-words whitespace-pre-wrap">{i.description}</p>
                {i.action && (
                  <p className="text-sm break-words whitespace-pre-wrap text-slate-700">
                    {t('incident.action')}：{i.action}
                  </p>
                )}
                <p className="text-sm text-muted">
                  {formatTokyoTime(new Date(i.occurred_at))}・{storeName(stores.data?.find((s) => s.id === i.store_id), currentLocale())}・{i.reporter}
                </p>
                {report ? (
                  <Link className={link} to={`/hq-reports?open=${report.id}`}>
                    ✅ {t('hqr.already')} ›
                  </Link>
                ) : (
                  canSend && (
                    <Link className={link} to="/hq-reports?new=1" state={{ store: i.store_id, kind: i.kind, body: i.description.slice(0, 1000), incident: i.id }}>
                      📨 {t('hqr.toHq')}
                    </Link>
                  )
                )}
              </div>
            )
          })}
        </>
      )}
      {next && (
        <>
          <h2 className="font-bold text-amber-950">⏭ {t('leadShift.next', { shift: t(`shift.${next.shift}`) })}</h2>
          <Changes rows={next.changes} />
        </>
      )}
      <p className="text-sm text-amber-950">{t('leadShift.note')}</p>
    </Card>
  )
}
