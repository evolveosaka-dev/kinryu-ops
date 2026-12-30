import { describe, expect, it } from 'vitest'
import { backToBack, bandsOverlap, dutyGaps, dutyTotals, minToTime, mondayOf, monthRange, timesToBand, type DutyCell } from './hqDuty'

describe('hqDuty', () => {
  it('converts times, an end before the start is on the next day', () => {
    expect(timesToBand('09:00', '18:00')).toEqual({ start_min: 540, end_min: 1080 })
    expect(timesToBand('23:00', '09:00')).toEqual({ start_min: 1380, end_min: 1980 })
    expect(timesToBand('', '09:00')).toBeNull()
    expect(minToTime(1980)).toBe('09:00')
  })
  it('finds overlaps, also across midnight', () => {
    const b = (s: string, e: string) => timesToBand(s, e)!
    expect(bandsOverlap([b('09:00', '18:00'), b('18:00', '23:00'), b('23:00', '09:00')])).toBe(false)
    expect(bandsOverlap([b('09:00', '18:00'), b('17:00', '23:00')])).toBe(true)
    expect(bandsOverlap([b('23:00', '09:00'), b('08:00', '12:00')])).toBe(true)
  })
  it('weeks start on Monday', () => {
    expect(mondayOf('2026-12-28')).toBe('2026-12-28')
    expect(mondayOf('2027-01-03')).toBe('2026-12-28')
  })
  const cell = (business_date: string, start_min: number, end_min: number, contact_id: string | null): DutyCell => ({ business_date, band_id: String(start_min), start_min, end_min, contact_id })
  it('lists the times without a person until they are over, also after midnight', () => {
    const cells = [cell('2027-01-04', 1380, 1920, null), cell('2027-01-05', 480, 1020, null), cell('2027-01-05', 1020, 1380, 'a')]
    expect(dutyGaps(cells, { date: '2027-01-05', min: 479 })).toHaveLength(2)
    expect(dutyGaps(cells, { date: '2027-01-05', min: 480 })).toEqual([cells[1]])
    expect(dutyGaps(cells, { date: '2027-01-05', min: 1020 })).toEqual([])
  })
  it('counts times and minutes per person', () => {
    expect(dutyTotals([cell('2027-01-04', 480, 1020, 'a'), cell('2027-01-05', 1380, 1920, 'a'), cell('2027-01-05', 0, 60, null)])).toEqual(new Map([['a', { count: 2, min: 1080 }]]))
  })
  it('finds duties without a rest in between, also across midnight', () => {
    const night = cell('2027-01-04', 1380, 1920, 'a')
    const cells = [night, cell('2027-01-05', 1020, 1380, 'a')]
    expect(backToBack(cells, cell('2027-01-05', 480, 1020, null), 'a')).toEqual(cells)
    expect(backToBack(cells, cell('2027-01-05', 480, 1020, null), 'b')).toEqual([])
    expect(backToBack(cells, cell('2027-01-06', 480, 1020, null), 'a')).toEqual([])
  })
  it('month ranges cross the year', () => {
    expect(monthRange('2026-12-30')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(monthRange('2026-12-30', 1)).toEqual({ from: '2027-01-01', to: '2027-01-31' })
    expect(monthRange('2027-01-31', 1)).toEqual({ from: '2027-02-01', to: '2027-02-28' })
  })
})
