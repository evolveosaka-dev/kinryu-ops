import { describe, expect, it } from 'vitest'
import { isPublished, publishDate } from './shiftPublish'
import { dayEntries, dayWishes, shortTime } from './shiftWish'

describe('submitted シフト希望', () => {
  it('lists the wishes of a day with their times', () => {
    expect(dayWishes({ early: 'afternoon', middle: 'from_1730', late: 'from_2200' }, ['early', 'middle', 'late'])).toEqual([
      { shift: 'early', label: '11-17', range: '11:00–17:00' },
      { shift: 'middle', label: '17:30～', range: '17:30–23:00' },
      { shift: 'late', label: '22:00～', range: '22:00–7:00' },
    ])
    expect(dayWishes({ early: 'full', early_until_1730: true }, ['early'])[0]!.range).toBe('7:00–17:30')
    // a shift that is not chosen does not count
    expect(dayWishes({ early: 'full', late: 'ok' }, ['late'])).toHaveLength(1)
    expect(dayWishes(undefined, ['early'])).toEqual([])
  })

  it('puts the decided shifts next to them, also those not asked for', () => {
    const a = { shift: 'late' as const, start_min: 1380, end_min: 1860 }
    const e = dayEntries({ early: 'full' }, ['early'], [a])
    expect(e.map((x) => [x.shift, Boolean(x.wish), Boolean(x.fixed)])).toEqual([
      ['early', true, false],
      ['late', false, true],
    ])
  })

  it('writes short times', () => {
    expect([[420, 1020], [1380, 1860], [1050, 1380], [420, 1050], [1380, 1440]].map(([s, x]) => shortTime({ start_min: s!, end_min: x! }))).toEqual(['7-17', '23-7', '17:30～', '7-17.5', '23-0'])
  })
})

describe('the day a month is shown to staff', () => {
  it('is the 25th of the month before', () => {
    expect(publishDate('2027-01-01')).toBe('2026-12-25')
    expect([isPublished('2027-01-01', '2026-12-24'), isPublished('2027-01-01', '2026-12-25'), isPublished('2026-12-01', '2026-12-22')]).toEqual([false, true, true])
  })
})
