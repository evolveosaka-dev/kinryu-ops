// The shift table of month M is shown to staff and 金龍本部 from the 25th of month M-1 (owner, 2026-12-22);
// managers see it at once. The database decides (shift_visible, migration 20261222000003); this is for the texts.
export const PUBLISH_DAY = 25

/** 2027-01-xx → 2026-12-25 */
export function publishDate(month: string): string {
  const d = new Date(`${month.slice(0, 7)}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() - 1)
  return `${d.toISOString().slice(0, 7)}-${PUBLISH_DAY}`
}

export const isPublished = (month: string, today: string) => today >= publishDate(month)
