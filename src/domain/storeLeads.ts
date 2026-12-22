// 責任者 / サブ責任者 per date × shift × store (owner, 2026-12-22; migration 20261222000001).
// The shift workbook lists everyone of the leader lists who works that shift at that store; the app keeps,
// for every part of the shift, the highest-priority person working then: A 7–11 + B 11–17 →
// A 7:00–11:00, then B 11:00–17:00.
import type { Shift } from './types'

export type LeadRole = 'chief' | 'sub'

export interface StoreLeadRow {
  business_date: string
  shift: Shift
  store_mark: string
  roster_name: string
  start_min: number
  end_min: number
  lead_role: LeadRole
  lead_rank: number | null
}

/** One person on duty from..to (minutes from 00:00 of the business date, may exceed 1440). */
export interface LeadSeg {
  name: string
  from: number
  to: number
}

export interface StoreLeads {
  chief: LeadSeg[]
  sub: LeadSeg[]
  /** nobody of either list works this shift at this store (the workbook writes 不在) */
  absent: boolean
}

/** 店舗の電話 (owner, 2026-12-22): 金龍本部 calls the store where the 責任者 / シフト担当 works. */
export const STORE_PHONE: Record<string, string> = {
  '①': '06-6211-3999',
  '⑤': '06-6649-1448',
}

const byPriority = (a: StoreLeadRow, b: StoreLeadRow) =>
  (a.lead_rank ?? 999) - (b.lead_rank ?? 999) || a.start_min - b.start_min || a.roster_name.localeCompare(b.roster_name, 'ja')

/** Who is on duty for one role, part by part (highest priority working then; same person merged). */
export function pickRole(rows: StoreLeadRow[], role: LeadRole): LeadSeg[] {
  const people = rows.filter((r) => r.lead_role === role).sort(byPriority)
  const cuts = [...new Set(people.flatMap((r) => [r.start_min, r.end_min]))].sort((a, b) => a - b)
  const out: LeadSeg[] = []
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!
    const to = cuts[i + 1]!
    const who = people.find((r) => r.start_min <= from && r.end_min >= to)
    if (!who) continue
    const last = out[out.length - 1]
    if (last && last.name === who.roster_name && last.to === from) last.to = to
    else out.push({ name: who.roster_name, from, to })
  }
  return out
}

export function storeLeads(rows: StoreLeadRow[], date: string, shift: Shift, storeMark: string): StoreLeads {
  const mine = rows.filter((r) => r.business_date === date && r.shift === shift && r.store_mark === storeMark)
  const chief = pickRole(mine, 'chief')
  const sub = pickRole(mine, 'sub')
  return { chief, sub, absent: chief.length === 0 && sub.length === 0 }
}

/** The person on duty at minute m (minutes from 00:00 of the business date). */
export const segAt = (segs: LeadSeg[], m: number) => segs.find((s) => s.from <= m && m < s.to)

/** The next person to take over after minute m (another name or after a gap). */
export function segNext(segs: LeadSeg[], m: number): LeadSeg | undefined {
  const cur = segAt(segs, m)
  return segs.find((s) => s.from > m && s.name !== cur?.name)
}
