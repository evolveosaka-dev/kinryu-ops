// 責任者 / サブ責任者 (owner, 2026-12-22; migration 20261222000001; シフト担当 dropped the same day).
// Rule, for every moment of a shift (both stores are open 24 h):
//   - ONE 責任者 for both stores = the first of the 責任者 list (by priority) working then, at either store;
//     when none of them works, the first of the サブ list working then (acting 責任者).
//   - the OTHER store gets ONE サブ責任者 = the first of the サブ list working there then, who runs that store
//     (when nobody of the サブ list is there, a 責任者-list person working there takes it).
//   - both are required: a store without either is 不在 (red).
// Hand-overs inside a shift (A 7–11 + B 11–17) are shown part by part.
import { tokyoParts } from './time'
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
  /** chosen by a manager for the whole shift (lead_overrides; wins over the rule) */
  manual?: boolean
  /** the person's account (1-to-1 message), null = no account */
  profile_id?: string | null
  /** own phone of a chosen person who is not in the shift table then (else: call the store) */
  phone?: string | null
}

/** Shift hours as minutes of the business date (遅番 runs past midnight). */
export const SHIFT_WINDOW: Record<Shift, [number, number]> = {
  early: [420, 1020],
  middle: [1020, 1380],
  late: [1380, 1860],
}

/** 店舗 order on screens (千日前, 御堂筋). */
export const LEAD_STORES = ['⑤', '①']

/** 店舗の電話 (owner, 2026-12-22): 金龍本部 calls the store. */
export const STORE_PHONE: Record<string, string> = {
  '①': '06-6211-3999',
  '⑤': '06-6649-1448',
}

/** One part of a shift at one store: who runs it and as what (name null = 不在). */
export interface StoreSeg {
  from: number
  to: number
  role: LeadRole | null
  name: string | null
  /** 責任者 taken from the サブ list (nobody of the 責任者 list works then) */
  acting?: boolean
  /** chosen by a manager */
  manual?: boolean
  profileId?: string | null
  phone?: string | null
}

/** One part of a shift: the 責任者 of both stores and where they work (name null = nobody). */
export interface ChiefSeg {
  from: number
  to: number
  name: string | null
  store: string | null
  acting?: boolean
  manual?: boolean
  profileId?: string | null
  phone?: string | null
}

export interface ShiftDuty {
  chief: ChiefSeg[]
  stores: Record<string, StoreSeg[]>
  /** some part of the shift has a store without 責任者 / サブ責任者 */
  missing: boolean
  /** nobody of either list is in the shift table for this date × shift */
  empty: boolean
}

const byPriority = (a: StoreLeadRow, b: StoreLeadRow) =>
  (a.lead_rank ?? 999) - (b.lead_rank ?? 999) || a.start_min - b.start_min || a.roster_name.localeCompare(b.roster_name, 'ja')

function merge<T extends { from: number; to: number }>(segs: T[], same: (a: T, b: T) => boolean): T[] {
  const out: T[] = []
  for (const s of segs) {
    const last = out[out.length - 1]
    if (last && last.to === s.from && same(last, s)) last.to = s.to
    else out.push({ ...s })
  }
  return out
}

/** Optional fields only when set (keeps segments comparable). */
const extra = (manual: boolean, profileId: string | null | undefined, phone?: string | null) => ({
  ...(manual ? { manual: true } : {}),
  ...(profileId ? { profileId } : {}),
  ...(phone ? { phone } : {}),
})

/** 責任者 and サブ責任者 of one date × shift, part by part (a manager's choice covers the whole shift). */
export function shiftDuty(rows: StoreLeadRow[], date: string, shift: Shift, stores: string[] = LEAD_STORES): ShiftDuty {
  const [w0, w1] = SHIFT_WINDOW[shift]
  const slot = rows.filter((r) => r.business_date === date && r.shift === shift)
  const mine = slot.filter((r) => !r.manual).sort(byPriority)
  const pickChief = slot.find((r) => r.manual && r.lead_role === 'chief')
  const pickSub = slot.find((r) => r.manual && r.lead_role === 'sub')
  const cuts = [...new Set([w0, w1, ...mine.flatMap((r) => [r.start_min, r.end_min])])].filter((m) => m >= w0 && m <= w1).sort((a, b) => a - b)
  const chief: ChiefSeg[] = []
  const per: Record<string, StoreSeg[]> = Object.fromEntries(stores.map((s) => [s, []]))
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!
    const to = cuts[i + 1]!
    const on = mine.filter((r) => r.start_min <= from && r.end_min >= to)
    const head = pickChief ?? on.find((r) => r.lead_role === 'chief') ?? on.find((r) => r.lead_role === 'sub')
    const acting = !pickChief && head?.lead_role === 'sub'
    const manual = !!pickChief
    chief.push({ from, to, name: head?.roster_name ?? null, store: head?.store_mark ?? null, acting, ...extra(manual, head?.profile_id, head?.phone) })
    for (const s of stores) {
      if (head && head.store_mark === s) {
        per[s]!.push({ from, to, role: 'chief', name: head.roster_name, acting, ...extra(manual, head.profile_id, head.phone) })
        continue
      }
      if (pickSub && pickSub.store_mark === s && pickSub.roster_name !== head?.roster_name) {
        per[s]!.push({ from, to, role: 'sub', name: pickSub.roster_name, ...extra(true, pickSub.profile_id, pickSub.phone) })
        continue
      }
      const taken = [head?.roster_name, pickSub?.roster_name]
      const here = on.filter((r) => r.store_mark === s && !taken.includes(r.roster_name))
      const sub = here.find((r) => r.lead_role === 'sub') ?? here.find((r) => r.lead_role === 'chief')
      per[s]!.push({ from, to, role: sub ? 'sub' : null, name: sub?.roster_name ?? null, ...extra(false, sub?.profile_id) })
    }
  }
  const sameStore = (a: StoreSeg, b: StoreSeg) => a.role === b.role && a.name === b.name && !!a.acting === !!b.acting && !!a.manual === !!b.manual
  const storesOut = Object.fromEntries(stores.map((s) => [s, merge(per[s]!, sameStore)]))
  return {
    chief: merge(chief, (a, b) => a.name === b.name && a.store === b.store && !!a.manual === !!b.manual),
    stores: storesOut,
    missing: Object.values(storesOut).some((segs) => segs.some((x) => !x.name)),
    empty: slot.length === 0,
  }
}

/** The part running at minute m (minutes from 00:00 of the business date). */
export const segAt = <T extends { from: number; to: number }>(segs: T[], m: number) => segs.find((s) => s.from <= m && m < s.to)

/** The next part after minute m with another person. */
export function segNext<T extends { from: number; to: number; name: string | null }>(segs: T[], m: number): T | undefined {
  const cur = segAt(segs, m)
  return segs.find((s) => s.from > m && s.name !== cur?.name)
}

/** HH:MM from minutes of the business date (25:00 → 1:00). */
export const hm = (m: number) => `${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, '0')}`

/** The minute of the business date now (遅番 after midnight → + 24 h). */
export function minuteNow(businessDate: string, at = new Date()): number {
  const { date, hour, minute } = tokyoParts(at)
  return (date > businessDate ? 1440 : 0) + hour * 60 + minute
}
