import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { BREAK_LIST } from '../domain/breaks'
import { formatMin } from '../domain/schedule'
import type { Shift } from '../domain/types'

const shiftOf = (start: number): Shift => (start < 1020 ? 'early' : start < 1260 ? 'middle' : 'late')

/** 75 → "1:15" (a length, not a clock time; the unit is in the caption) */
const hm = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`

/**
 * 「勤務時間と休憩時間のリスト」 (2026-11-03, owner): the breaks of the shift workbook's 勤務時間リスト (BREAK_LIST, same as
 * the payroll and the 28-hour rule), by shift, with the rule for times not in the list. Staff: 勤務予定; managers: 週28時間超え.
 * One fixed-layout table with h:mm lengths so the columns line up in every language.
 */
export function BreakList({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return (
    <details className={`rounded-xl border border-line bg-white p-2 ${className}`}>
      <summary className="min-h-11 cursor-pointer py-2 font-bold text-brand">🕒 {t('breaks.title')}</summary>
      <p className="mb-2 text-sm">{t('breaks.intro')}</p>
      <table className="w-full table-fixed text-sm tabular-nums">
        <colgroup>
          <col className="w-[37%]" />
          <col className="w-[21%]" />
          <col className="w-[21%]" />
          <col className="w-[21%]" />
        </colgroup>
        <thead>
          <tr className="text-xs text-muted">
            <th className="pb-0.5 text-left font-bold">{t('breaks.time')}</th>
            <th className="pb-0.5 text-right font-bold">{t('breaks.length')}</th>
            <th className="pb-0.5 text-right font-bold">{t('breaks.break')}</th>
            <th className="pb-0.5 text-right font-bold">{t('breaks.worked')}</th>
          </tr>
          <tr className="border-b border-line text-xs text-muted">
            <th colSpan={4} className="pb-1 text-right font-normal">
              {t('breaks.unit')}
            </th>
          </tr>
        </thead>
        <tbody>
          {(['early', 'middle', 'late'] as const).map((s) => (
            <Fragment key={s}>
              <tr>
                <th colSpan={4} className="bg-surface px-1 pt-2 pb-1 text-left font-bold">
                  {t(`shift.${s}`)}
                </th>
              </tr>
              {BREAK_LIST.filter(([start]) => shiftOf(start) === s).map(([start, end, worked]) => (
                <tr key={`${start}-${end}`} className="border-b border-line">
                  <td className="py-1 whitespace-nowrap">
                    {formatMin(start)}–{formatMin(end)}
                  </td>
                  <td className="py-1 text-right">{hm(end - start)}</td>
                  <td className="py-1 text-right font-bold text-blue-800">{hm(end - start - worked)}</td>
                  <td className="py-1 text-right">{hm(worked)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="mt-2 rounded-lg bg-surface p-2 text-xs whitespace-pre-line">{t('breaks.other')}</p>
    </details>
  )
}
