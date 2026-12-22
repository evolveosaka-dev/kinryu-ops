// シフト希望提出 → 提出した希望: one day of the submitted request next to the decided shifts.
import { formatMin } from './schedule'
import { CHOICE_LABEL, type DayChoice } from './shiftRequest'
import { SHIFTS, type Shift } from './types'

export interface Wish {
  shift: Shift
  /** short, for the calendar cell: 7-17 */
  label: string
  /** 7:00–17:00 */
  range: string
}

const RANGE: Record<Shift, Record<string, [number, number]>> = {
  early: { full: [420, 1020], morning: [420, 660], afternoon: [660, 1020] },
  middle: { ok: [1020, 1380], from_1730: [1050, 1380] },
  late: { ok: [1380, 1860], from_2200: [1320, 1860] },
}
const UNTIL_1730 = 1050

const range = (from: number, to: number) => `${formatMin(from)}–${formatMin(to)}`

/** What was asked for on a day, in shift order. */
export function dayWishes(day: DayChoice | undefined, shifts: Shift[]): Wish[] {
  return SHIFTS.flatMap((shift) => {
    const choice = shifts.includes(shift) ? day?.[shift] : undefined
    const r = choice && RANGE[shift][choice]
    if (!r) return []
    const later = shift === 'early' && day?.early_until_1730 && choice !== 'morning'
    return [{ shift, label: CHOICE_LABEL[shift][choice]!, range: range(r[0], later ? UNTIL_1730 : r[1]) }]
  })
}

/** Short time of a decided shift for the cell: 7-17, 17:30～ when it does not start on the hour. */
export function shortTime(a: { start_min: number; end_min: number }): string {
  if (a.start_min % 60) return `${formatMin(a.start_min)}～`
  return a.end_min % 60 ? `${a.start_min / 60}-${(a.end_min / 60) % 24}` : `${(a.start_min / 60) % 24}-${(a.end_min / 60) % 24}`
}

export interface DayEntry<A> {
  shift: Shift
  wish: Wish | null
  /** the decided shift, when the person works it */
  fixed: A | null
}

/** Wishes and decided shifts of a day, one entry per shift. */
export function dayEntries<A extends { shift: Shift }>(day: DayChoice | undefined, shifts: Shift[], assigned: A[]): DayEntry<A>[] {
  const wishes = dayWishes(day, shifts)
  return SHIFTS.flatMap((shift) => {
    const wish = wishes.find((w) => w.shift === shift) ?? null
    const fixed = assigned.find((a) => a.shift === shift) ?? null
    return wish || fixed ? [{ shift, wish, fixed }] : []
  })
}
