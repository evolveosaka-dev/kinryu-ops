import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useToast } from '../../components/Toast'
import { minToTime, type HqBand } from '../../domain/hqDuty'
import { formatShortDate, formatTokyoTime, tokyoParts } from '../../domain/time'

export const bandLabel = (b: Pick<HqBand, 'start_min' | 'end_min'>) => `${minToTime(b.start_min)}〜${minToTime(b.end_min)}`
export const stamp = (iso: string) => `${formatShortDate(tokyoParts(new Date(iso)).date)} ${formatTokyoTime(new Date(iso))}`

/** 保存しました + read everything of 本部の担当 again */
export function useSaved(onDone: () => void) {
  const { t } = useTranslation('manager')
  const toast = useToast()
  const queryClient = useQueryClient()
  return () => {
    toast(t('hq.saved'))
    void queryClient.invalidateQueries({ queryKey: ['hq'] })
    onDone()
  }
}
