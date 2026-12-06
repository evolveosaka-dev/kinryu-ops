import { describe, expect, it } from 'vitest'
import { isValidPhone, leadCandidates, leadSlotAt, missingLeads, nextLeadSlot, normalizePhone, telHref } from './shiftLead'

// Tokyo = UTC+9
const at = (iso: string) => new Date(`${iso}+09:00`)

describe('シフト担当', () => {
  it('slot now by the shift table hours', () => {
    expect(leadSlotAt(at('2026-12-06T06:59:00'))).toEqual({ businessDate: '2026-12-05', shift: 'late' })
    expect(leadSlotAt(at('2026-12-06T07:00:00'))).toEqual({ businessDate: '2026-12-06', shift: 'early' })
    expect(leadSlotAt(at('2026-12-06T17:00:00'))).toEqual({ businessDate: '2026-12-06', shift: 'middle' })
    expect(leadSlotAt(at('2026-12-06T23:30:00'))).toEqual({ businessDate: '2026-12-06', shift: 'late' })
    expect(nextLeadSlot({ businessDate: '2026-12-31', shift: 'late' })).toEqual({ businessDate: '2027-01-01', shift: 'early' })
    expect(nextLeadSlot({ businessDate: '2026-12-06', shift: 'early' })).toEqual({ businessDate: '2026-12-06', shift: 'middle' })
  })

  it('phone numbers', () => {
    expect(normalizePhone('０９０ (1234) 5678')).toBe('090-1234-5678')
    expect(normalizePhone('090ー1234ー5678')).toBe('090-1234-5678')
    expect(normalizePhone('  ')).toBeNull()
    expect(isValidPhone('090-1234-5678')).toBe(true)
    expect(isValidPhone('09012345678')).toBe(true)
    expect(isValidPhone('+81-90-1234-5678')).toBe(true)
    expect(isValidPhone('1234')).toBe(false)
    expect(isValidPhone('abc-defg-hijk')).toBe(false)
    expect(telHref('090-1234-5678')).toBe('tel:09012345678')
  })

  it('candidates: working that shift first (by start), then the rest', () => {
    const people = [
      { roster_name: 'ア', phone: '090-0000-0001' },
      { roster_name: 'イ', phone: null },
      { roster_name: 'ウ', phone: '090-0000-0003' },
    ]
    const shifts = [
      { roster_name: 'ウ', business_date: '2026-12-06', shift: 'middle' as const, start_min: 1020 },
      { roster_name: 'イ', business_date: '2026-12-06', shift: 'middle' as const, start_min: 990 },
      { roster_name: 'ア', business_date: '2026-12-06', shift: 'early' as const, start_min: 420 },
    ]
    expect(leadCandidates(people, shifts, { businessDate: '2026-12-06', shift: 'middle' }).map((c) => [c.roster_name, c.working])).toEqual([
      ['イ', true],
      ['ウ', true],
      ['ア', false],
    ])
  })

  it('missing leads only on dates with a shift table', () => {
    const leads = [{ business_date: '2026-12-06', shift: 'early' as const }]
    expect(missingLeads(leads, '2026-12-06', '2026-12-07', (d) => d === '2026-12-06')).toEqual([
      { businessDate: '2026-12-06', shift: 'middle' },
      { businessDate: '2026-12-06', shift: 'late' },
    ])
  })
})
