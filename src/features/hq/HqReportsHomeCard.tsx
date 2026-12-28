import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Card } from '../../components/ui'
import { HqReportRow } from './HqReportsPage'
import { useHqAccess, useHqReports } from './reportData'

/** ホーム: 本部への連絡 for those who may send, and the open ones I can see. Hidden for everybody else. */
export function HqReportsHomeCard() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const canSend = useHqAccess().data?.can_send ?? false
  const open = (useHqReports().data ?? []).filter((r) => r.status !== 'closed')
  if (!canSend && open.length === 0) return null
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[17px] font-bold">📨 {t('hqr.title')}</h2>
        <Link to="/hq-reports" className="flex min-h-11 items-center font-bold text-brand">
          {t('hqr.all')} ›
        </Link>
      </div>
      {open.slice(0, 3).map((r) => (
        <HqReportRow key={r.id} r={r} onOpen={() => navigate(`/hq-reports?open=${r.id}`)} />
      ))}
      {canSend && (
        <Link to="/hq-reports?new=1" className="flex min-h-12 items-center justify-center rounded-xl border-[1.5px] border-brand bg-white font-bold text-brand">
          📨 {t('hqr.new')}
        </Link>
      )}
    </Card>
  )
}
