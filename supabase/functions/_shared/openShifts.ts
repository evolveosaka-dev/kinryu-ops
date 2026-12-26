// 人が足りない日: which shifts of the monthly workbook still need people. No imports but the workbook reader's types,
// so Deno and the tests (src/domain/openShifts.test.ts) load the same file.
//
// The sheets 早番 / 中番 / 遅番 have a column 必要人数 (people needed that day, both stores) and 研修 (trainees counted in
// the attendance but not as staff). The number missing = 必要人数 − (people − trainees), like the workbook's 過不足, with two
// differences: a person whose end time the workbook's COUNTIF does not know (11-16, 22-7) counts as present, and the
// morning of 早番 (7-11, two people per store) is checked too — the workbook only counts who stays until 17:00.
// 必要人数 does not say which store: the split follows the sheet シフトベース (see TARGET_MIDOSUJI).
import type { ImportedRow, Shift } from './shiftWorkbook.ts'

export interface Need {
  business_date: string
  shift: Shift
  /** 必要人数 of both stores */
  total: number
  /** 研修 column: present but not counted */
  trainees: number
}

export interface OpenSlot {
  business_date: string
  shift: Shift
  store_mark: '①' | '⑤'
  start_min: number
  end_min: number
  needed: number
}

type Mark = OpenSlot['store_mark']
const MARKS: Mark[] = ['①', '⑤']

/** シフトベース: people at 御堂筋 for a total; 千日前 gets the rest. */
const TARGET_MIDOSUJI: Record<Shift, (total: number) => number> = {
  early: (n) => (n <= 4 ? 2 : 3),
  middle: (n) => (n <= 5 ? 2 : 3),
  late: (n) => (n <= 4 ? 2 : 3),
}

const MORNING_PER_STORE = 2

/** Gives the missing people to the store that is furthest below its number, one by one. */
function share(missing: number, target: Record<Mark, number>, present: Record<Mark, number>): Record<Mark, number> {
  const out: Record<Mark, number> = { '①': 0, '⑤': 0 }
  for (let i = 0; i < missing; i++) {
    const gap = (m: Mark) => target[m] - present[m] - out[m]
    out[gap('①') >= gap('⑤') ? '①' : '⑤']++
  }
  return out
}

export function openSlots(rows: ImportedRow[], needs: Need[]): OpenSlot[] {
  const out: OpenSlot[] = []
  for (const n of needs) {
    if (!(n.total > 0)) continue
    const here = rows.filter((r) => r.business_date === n.business_date && r.shift === n.shift)
    const count = (test: (r: ImportedRow) => boolean): Record<Mark, number> => ({
      '①': here.filter((r) => r.store_mark === '①' && test(r)).length,
      '⑤': here.filter((r) => r.store_mark === '⑤' && test(r)).length,
    })
    const add = (store_mark: Mark, start: number, end: number, needed: number) => {
      if (needed > 0) out.push({ business_date: n.business_date, shift: n.shift, store_mark, start_min: start * 60, end_min: end * 60, needed })
    }
    const first = TARGET_MIDOSUJI[n.shift](n.total)
    const target: Record<Mark, number> = { '①': first, '⑤': n.total - first }
    const short = (present: Record<Mark, number>, want: Record<Mark, number>, trainees: number) =>
      share(Math.max(0, want['①'] + want['⑤'] - present['①'] - present['⑤'] + trainees), want, present)

    if (n.shift === 'early') {
      const afternoon = short(count((r) => r.end_min >= 16 * 60), target, n.trainees)
      const morning = short(count((r) => r.start_min <= 7 * 60), { '①': MORNING_PER_STORE, '⑤': MORNING_PER_STORE }, 0)
      for (const m of MARKS) {
        const full = Math.min(morning[m], afternoon[m])
        add(m, 7, 17, full)
        add(m, 7, 11, morning[m] - full)
        add(m, 11, 17, afternoon[m] - full)
      }
    } else if (n.shift === 'middle') {
      const miss = short(count(() => true), target, n.trainees)
      for (const m of MARKS) add(m, 17, 23, miss[m])
    } else {
      const miss = short(count(() => true), target, n.trainees)
      const untilMorning = count((r) => r.end_min >= 31 * 60)
      // 22-5 only on a normal Friday (5 people); 年始 uses 23-5
      const friday = n.total === 5 && new Date(`${n.business_date}T00:00:00Z`).getUTCDay() === 5
      for (const m of MARKS) {
        // two people stay until 7:00; the third works 23-5 (normal Fridays 22-5)
        const long = Math.min(miss[m], Math.max(0, 2 - untilMorning[m]))
        add(m, 23, 31, long)
        add(m, friday ? 22 : 23, 29, miss[m] - long)
      }
    }
  }
  return out
}
