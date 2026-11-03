// 実働時間 for the 28-hour rule (留学・家族滞在, 2026-11-03, owner): shift length minus the break, as the payroll does.
// The breaks are the shift workbook's sheet 勤務時間リスト (「勤務時間と休憩時間のリスト（登録シフト）」, the same in
// 2026-04 / 10 / 11): one fixed break per registered shift, by start–end (the store mark does not change it; no two
// shifts share a start–end). Same table in SQL public.worked_min (migration 20261103000002, checked by
// src/domain/breaks.test.ts). Pure, no imports: used by the app (src/domain/breaks.ts) and send-notifications.

/** start / end as in shift_assignments (minutes from 00:00 of the business date; late shifts end after 1440). */
export interface Timed {
  start_min: number
  end_min: number
  /** the shift-table end when the shift was extended (勤務延長) */
  original_end_min?: number | null
}

/** [start_min, end_min, worked_min] — start / end as in shift_assignments (late shifts end after 1440). */
export const BREAK_LIST: readonly (readonly [number, number, number])[] = [
  // 早番
  [420, 660, 225], //    7-11    4 h   休憩 15
  [420, 720, 285], //    7-12    5 h   休憩 15
  [420, 810, 345], //    7-13.5  6.5 h 休憩 45
  [420, 840, 375], //    7-14    7 h   休憩 45
  [420, 1020, 525], //   7-17   10 h   休憩 75
  [420, 1050, 555], //   7-17.5 10.5 h 休憩 75
  [540, 1020, 420], //   9-17    8 h   休憩 60
  [540, 1050, 450], //   9-17.5  8.5 h 休憩 60
  [660, 1020, 315], //  11-17    6 h   休憩 45
  [660, 1050, 345], //  11-17.5  6.5 h 休憩 45
  [810, 1020, 195], // 13.5-17   3.5 h 休憩 15
  [810, 1050, 225], // 13.5-17.5 4 h   休憩 15
  [840, 1020, 165], //  14-17    3 h   休憩 15
  // 中番
  [1020, 1260, 225], // 17-21    4 h   休憩 15
  [1020, 1380, 315], // 17-23    6 h   休憩 45
  [1050, 1380, 285], // 17.5-23  5.5 h 休憩 45
  [1080, 1380, 255], // 18-23    5 h   休憩 45
  // 遅番
  [1260, 1860, 525], // 21-7    10 h   休憩 75
  [1320, 1740, 360], // 22-5     7 h   休憩 60
  [1320, 1860, 465], // 22-7     9 h   休憩 75
  [1380, 1740, 315], // 23-5     6 h   休憩 45
  [1380, 1860, 420], // 23-7     8 h   休憩 60
]

const LIST = new Map(BREAK_LIST.map(([s, e, w]) => [`${s}-${e}`, e - s - w]))

/** 労働基準法34条: over 6 h → 45 min, over 8 h → 60 min. */
export const legalBreak = (len: number) => (len > 480 ? 60 : len > 360 ? 45 : 0)

/**
 * Break minutes of a shift: 勤務時間リスト when its start–end is there; otherwise (勤務延長, 早退, cells not in the list)
 * the larger of the listed break of the shift-table times (start – original end) and the legal minimum.
 */
export function breakMin(a: Timed): number {
  const listed = LIST.get(`${a.start_min}-${a.end_min}`)
  if (listed !== undefined) return listed
  const base = a.original_end_min != null ? (LIST.get(`${a.start_min}-${a.original_end_min}`) ?? 0) : 0
  return Math.min(a.end_min - a.start_min, Math.max(base, legalBreak(a.end_min - a.start_min)))
}

/** 実働 minutes = end − start − break. */
export const workedMin = (a: Timed) => a.end_min - a.start_min - breakMin(a)
