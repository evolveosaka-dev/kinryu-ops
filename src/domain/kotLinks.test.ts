import { describe, expect, it } from 'vitest'
import { linkRows, unlinkedPeople } from './kotLinks'

const people = [
  { code: '5-384', name: 'へイン テット アウン', type_name: 'パート', key: 'k1' },
  { code: '5-363', name: 'カスン バンダーラ', type_name: 'パート', key: 'k2' },
]

describe('kot links', () => {
  it('compares shift days with KOT days and flags a big difference', () => {
    const rows = linkRows(
      ['ヘイン', '新人'],
      [{ roster_name: 'ヘイン', kot_code: '5-384', method: 'code' }],
      people,
      [
        { roster_name: 'ヘイン', month: '2026-10-01', days: 20 },
        { roster_name: '新人', month: '2026-10-01', days: 5 },
      ],
      [{ employee_key: 'k1', month: '2026-10-01', working_days: 16 }],
      ['2026-09-01', '2026-10-01'],
    )
    expect(rows[0]!.person?.code).toBe('5-384')
    expect(rows[0]!.maxDiff).toBe(4)
    expect(rows[0]!.warn).toBe(true)
    expect(rows[0]!.months[0]).toEqual({ month: '2026-09-01', shiftDays: null, kotDays: null })
    expect(rows[1]!.link).toBeNull()
    expect(rows[1]!.warn).toBe(false)
    expect(unlinkedPeople(people, [{ roster_name: 'ヘイン', kot_code: '5-384', method: 'code' }]).map((p) => p.code)).toEqual(['5-363'])
  })
})
