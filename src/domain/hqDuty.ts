// 本部の連絡先 (owner, 2026-12-28; migration 20261228000001): time bands of the weekly plan.
import { addDays, weekdayOf } from './time'

export interface HqBand {
  id?: string
  start_min: number
  end_min: number
  /** contact id per weekday, 0 = 日 … 6 = 土 (null = nobody) */
  days: (string | null)[]
}

/** 540 → "09:00" (24:00 and later wrap to the next day). */
export const minToTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/** Band from two time boxes; an end at or before the start is on the next day. */
export function timesToBand(start: string, end: string): { start_min: number; end_min: number } | null {
  const min = (s: string) => (/^\d{2}:\d{2}$/.test(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null)
  const a = min(start)
  const b = min(end)
  if (a === null || b === null) return null
  return { start_min: a, end_min: b <= a ? b + 1440 : b }
}

/** Same rule as save_hq_week(): a time must not be covered twice, also across midnight. */
export const bandsOverlap = (bands: Pick<HqBand, 'start_min' | 'end_min'>[]) =>
  bands.some((x, i) => bands.some((y, j) => i !== j && [-1440, 0, 1440].some((d) => x.start_min < y.end_min + d && y.start_min + d < x.end_min)))

/** Monday of the week of a date. */
export const mondayOf = (date: string) => addDays(date, -((weekdayOf(date) + 6) % 7))

export interface DutyCell {
  business_date: string
  band_id: string
  start_min: number
  end_min: number
  contact_id: string | null
}

/** Minutes since 1970 on the Tokyo clock, so that dates and bands can be compared. */
const absMin = (date: string, min: number) => Date.parse(`${date}T00:00:00Z`) / 60_000 + min

/** Times without a person that are not over yet (now = Tokyo date + minutes since midnight). */
export const dutyGaps = <T extends DutyCell>(cells: T[], now: { date: string; min: number }) =>
  cells.filter((c) => !c.contact_id && absMin(c.business_date, c.end_min) > absMin(now.date, now.min))

/** Times and minutes per person. */
export function dutyTotals(cells: DutyCell[]) {
  const out = new Map<string, { count: number; min: number }>()
  for (const c of cells) {
    if (!c.contact_id) continue
    const o = out.get(c.contact_id) ?? { count: 0, min: 0 }
    out.set(c.contact_id, { count: o.count + 1, min: o.min + c.end_min - c.start_min })
  }
  return out
}

/** The person's duties that end when this one starts or start when it ends (no rest in between). */
export const backToBack = <T extends DutyCell>(cells: T[], cell: DutyCell, person: string) =>
  cells.filter(
    (c) =>
      c.contact_id === person &&
      (absMin(c.business_date, c.end_min) === absMin(cell.business_date, cell.start_min) || absMin(c.business_date, c.start_min) === absMin(cell.business_date, cell.end_min)),
  )

/** First and last date of the month of a date, moved by n months. */
export function monthRange(date: string, n = 0): { from: string; to: string } {
  const [y, m] = [Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + n]
  const iso = (d: number, mm: number) => new Date(Date.UTC(y, mm, d)).toISOString().slice(0, 10)
  return { from: iso(1, m), to: iso(0, m + 1) }
}
