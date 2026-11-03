// シフト表の名前 ↔ KING OF TIME: the link list and a check of each link against the days worked.
// Days with a shift (shift table) vs KOT 出勤日数 per month; a big difference means a wrong link,
// work outside the shift table, or forgotten clock-ins.

export type LinkMethod = 'code' | 'name' | 'manual'

export interface KotLink {
  roster_name: string
  kot_code: string
  method: LinkMethod
}

export interface LinkPerson {
  code: string
  name: string
  type_name: string | null
  key: string
}

export interface LinkMonth {
  month: string
  shiftDays: number | null
  kotDays: number | null
}

export interface LinkRow {
  roster: string
  link: KotLink | null
  person: LinkPerson | null
  months: LinkMonth[]
  /** largest |shift days − KOT days| over the months that have both */
  maxDiff: number
  warn: boolean
}

/** A link is suspicious when a month differs by this many days or more. */
export const LINK_WARN_DAYS = 3

export function linkRows(
  roster: string[],
  links: KotLink[],
  people: LinkPerson[],
  shiftDays: { roster_name: string; month: string; days: number }[],
  kotDays: { employee_key: string; month: string; working_days: number | null }[],
  months: string[],
): LinkRow[] {
  return roster.map((name) => {
    const link = links.find((l) => l.roster_name === name) ?? null
    const person = link ? (people.find((p) => p.code === link.kot_code) ?? null) : null
    const ms = months.map((month) => ({
      month,
      shiftDays: shiftDays.find((s) => s.roster_name === name && s.month === month)?.days ?? null,
      kotDays: person ? (kotDays.find((k) => k.employee_key === person.key && k.month === month)?.working_days ?? null) : null,
    }))
    const diffs = ms.filter((m) => m.shiftDays !== null && m.kotDays !== null).map((m) => Math.abs(m.shiftDays! - m.kotDays!))
    const maxDiff = diffs.length ? Math.max(...diffs) : 0
    return { roster: name, link, person, months: ms, maxDiff, warn: maxDiff >= LINK_WARN_DAYS }
  })
}

/** KOT people no shift-table name points to. */
export function unlinkedPeople(people: LinkPerson[], links: KotLink[]): LinkPerson[] {
  return people.filter((p) => !links.some((l) => l.kot_code === p.code))
}
