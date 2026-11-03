import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../../app/auth'
import { ErrorBox } from '../../components/ui'
import { VISA_WEEK_MODES, type VisaWeekMode } from '../../domain/shiftChange'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { useVisaWeekMode } from '../shift/changeData'

/** 「📅 週の数え方：月曜〜日曜」 — one line for the 週28時間超え sheet. */
export function VisaModeLine() {
  const { t } = useTranslation('manager')
  const mode = useVisaWeekMode()
  if (!mode.data) return null
  return <p className="text-sm font-bold text-slate-800">📅 {t('visaMode.current', { mode: t(`visaMode.${mode.data}`) })}</p>
}

/**
 * 週28時間の数え方 (2026-11-03, owner chose Monday–Sunday, switchable back to any 7 days in a row): every manager sees it,
 * only a システム管理者 (not a test account) changes it (RPC set_visa_week_mode, which re-runs check_visa_hours).
 */
export function VisaModeCard() {
  const { t } = useTranslation('manager')
  const { isAdmin, profile } = useAuth()
  const queryClient = useQueryClient()
  const mode = useVisaWeekMode()
  const canEdit = isAdmin && !profile?.is_test_account
  const save = useMutation({
    mutationFn: async (m: VisaWeekMode) => unwrap(await supabase.rpc('set_visa_week_mode', { p_mode: m })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['visa_week_mode'] })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'visa_windows'] })
    },
  })
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-violet-200 bg-violet-50 p-3">
      <h2 className="font-bold">🎓 {t('visaMode.title')}</h2>
      <div className="grid grid-cols-2 gap-2">
        {VISA_WEEK_MODES.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode.data === m}
            disabled={!canEdit || save.isPending || mode.data === m}
            onClick={() => save.mutate(m)}
            className={cx(
              'min-h-11 rounded-lg border-[1.5px] px-2 text-sm font-bold',
              mode.data === m ? 'border-brand bg-brand text-white' : 'border-line bg-white',
              !canEdit && mode.data !== m && 'opacity-50',
            )}
          >
            {t(`visaMode.${m}`)}
          </button>
        ))}
      </div>
      <p className="text-xs whitespace-pre-line text-slate-700">{t('visaMode.help')}</p>
      {!canEdit && <p className="text-xs text-slate-600">{t('visaMode.adminOnly')}</p>}
      {save.error && <ErrorBox message={errorMessage(save.error)} />}
    </section>
  )
}
