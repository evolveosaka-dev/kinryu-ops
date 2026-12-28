import { describe, expect, it } from 'vitest'
import { bandsOverlap, minToTime, mondayOf, timesToBand } from './hqDuty'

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
})
