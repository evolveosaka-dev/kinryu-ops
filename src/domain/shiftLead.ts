// シフト担当 (2026-12-06): one person per business date × shift answers 金龍社 for both stores.
// Same rules as SQL (migration 20261206000001): current_slot(), set_shift_lead(), the lead_phone check.
import { addDays, tokyoParts } from './time'
import { SHIFTS, type Shift } from './types'

/** Version of the privacy notice; 2 = the schedule and the シフト担当's phone are shown to 金龍社. */
export const PRIVACY_VERSION = 2

export interface ShiftLead {
  business_date: string
  shift: Shift
  roster_name: string
  /** where the シフト担当 works that shift (null = not on it); the app shows that store's phone (2026-12-22) */
  store_mark: string | null
  is_now: boolean
  is_next: boolean
}

export interface LeadSlot {
  businessDate: string
  shift: Shift
}

export const slotKey = (date: string, shift: Shift) => `${date}|${shift}`
/** Sortable: earlier slot < later slot. */
export const slotRank = (date: string, shift: Shift) => `${date}|${SHIFTS.indexOf(shift)}`

/** The shift running now by the shift table hours (早番 7–17, 中番 17–23, 遅番 23–7 = previous date). */
export function leadSlotAt(at: Date): LeadSlot {
  const { date, hour } = tokyoParts(at)
  if (hour < 7) return { businessDate: addDays(date, -1), shift: 'late' }
  if (hour < 17) return { businessDate: date, shift: 'early' }
  if (hour < 23) return { businessDate: date, shift: 'middle' }
  return { businessDate: date, shift: 'late' }
}

export function nextLeadSlot(s: LeadSlot): LeadSlot {
  if (s.shift === 'early') return { businessDate: s.businessDate, shift: 'middle' }
  if (s.shift === 'middle') return { businessDate: s.businessDate, shift: 'late' }
  return { businessDate: addDays(s.businessDate, 1), shift: 'early' }
}

/** All slots of the dates from..to (inclusive), in order. */
export function slotsBetween(from: string, to: string): LeadSlot[] {
  const out: LeadSlot[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) for (const shift of SHIFTS) out.push({ businessDate: d, shift })
  return out
}

/** Same normalisation as the profile trigger: full-width digits, spaces and brackets → 090-1234-5678. */
export function normalizePhone(raw: string): string | null {
  const s = raw
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[＋]/g, '+')
    .replace(/[－ー‐]/g, '-')
    .replace(/[\s()（）]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
  return s === '' ? null : s
}

export const isValidPhone = (s: string) => /^\+?[0-9][0-9-]{8,16}[0-9]$/.test(s)

/** tel: link (digits and + only). */
export const telHref = (phone: string) => `tel:${phone.replace(/[^0-9+]/g, '')}`

export interface LeadPerson {
  roster_name: string
  /** 責任者 / サブ責任者 order for 「空いているシフトを埋める」 (lower = first; managers without a list = 50) */
  prio: number
}

export interface LeadCandidate extends LeadPerson {
  /** works in that shift (any store) */
  working: boolean
}

/**
 * People who may be シフト担当 for one slot: those working that shift first (by start time), then the others
 * (by name).
 */
export function leadCandidates(
  people: LeadPerson[],
  assignments: { roster_name: string; business_date: string; shift: Shift; start_min: number }[],
  slot: LeadSlot,
): LeadCandidate[] {
  const start = new Map<string, number>()
  for (const a of assignments)
    if (a.business_date === slot.businessDate && a.shift === slot.shift)
      start.set(a.roster_name, Math.min(start.get(a.roster_name) ?? Infinity, a.start_min))
  return people
    .map((p) => ({ ...p, working: start.has(p.roster_name) }))
    .sort((a, b) =>
      a.working !== b.working
        ? a.working
          ? -1
          : 1
        : a.working
          ? start.get(a.roster_name)! - start.get(b.roster_name)! || a.roster_name.localeCompare(b.roster_name, 'ja')
          : a.roster_name.localeCompare(b.roster_name, 'ja'),
    )
}

/** Slots from..to with nobody, for the manager alert (only dates whose shift table is in the app). */
export function missingLeads(leads: Pick<ShiftLead, 'business_date' | 'shift'>[], from: string, to: string, hasShifts: (date: string) => boolean): LeadSlot[] {
  const have = new Set(leads.map((l) => slotKey(l.business_date, l.shift)))
  return slotsBetween(from, to).filter((s) => hasShifts(s.businessDate) && !have.has(slotKey(s.businessDate, s.shift)))
}
