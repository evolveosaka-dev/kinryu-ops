import { describe, expect, it } from 'vitest'
import { BREAK_LIST, breakMin, legalBreak, workedMin } from './breaks'

const h = (x: number) => Math.round(x * 60)

describe('実働 for the 28-hour rule (勤務時間リスト)', () => {
  it('uses the break of the list (same as the payroll)', () => {
    expect(workedMin({ start_min: h(7), end_min: h(17) })).toBe(h(8.75)) // 7-17: 1 h 15
    expect(workedMin({ start_min: h(17), end_min: h(23) })).toBe(h(5.25)) // 17-23: 45 min
    expect(workedMin({ start_min: h(23), end_min: h(31) })).toBe(h(7)) // 23-7: 1 h
    expect(workedMin({ start_min: h(7), end_min: h(12) })).toBe(h(4.75)) // 早番 5 h: 15 min
    expect(workedMin({ start_min: h(18), end_min: h(23) })).toBe(h(4.25)) // 中番 5 h: 45 min
  })

  it('outside the list: the larger of the shift-table break and the legal minimum', () => {
    // 勤務延長 7-17.5 → 18: list break of 7-17.5 = 75 min
    expect(breakMin({ start_min: h(7), end_min: h(18), original_end_min: h(17.5) })).toBe(75)
    // 23-7 → 8 (ext. 1 h): list 60, legal 60
    expect(breakMin({ start_min: h(23), end_min: h(32), original_end_min: h(31) })).toBe(60)
    // cells not in the list
    expect(breakMin({ start_min: h(12), end_min: h(17) })).toBe(0) // 5 h
    expect(breakMin({ start_min: h(22.5), end_min: h(31) })).toBe(60) // 8.5 h
    expect(breakMin({ start_min: h(23), end_min: h(35) })).toBe(60) // ①23-11 written as one cell
    expect(breakMin({ start_min: h(9), end_min: h(11) })).toBe(0)
  })

  it('legal minimum (労基法34条)', () => {
    expect([360, 361, 480, 481].map(legalBreak)).toEqual([0, 45, 45, 60])
  })

  it('every listed break meets the legal minimum and no two shifts share a start–end', () => {
    for (const [s, e, w] of BREAK_LIST) expect(e - s - w).toBeGreaterThanOrEqual(legalBreak(e - s))
    expect(new Set(BREAK_LIST.map(([s, e]) => `${s}-${e}`)).size).toBe(BREAK_LIST.length)
  })

  it('SQL public.worked_min has the same list', () => {
    const sql = Object.values(import.meta.glob<string>('../../supabase/migrations/20261103000002_visa_worked_hours.sql', { eager: true, query: '?raw', import: 'default' }))[0]!
    const body = /with list \(s, e, w\) as \(values([\s\S]*?)\n\s*\)/.exec(sql)![1]!
    const rows = [...body.matchAll(/\((\d+), (\d+), (\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])])
    expect(rows).toEqual(BREAK_LIST.map((r) => [...r]))
  })
})
