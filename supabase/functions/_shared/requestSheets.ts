// The rows of the workbook sheets 早番希望 / 中番希望 / 遅番希望 for the Edge Function shift-sync.
// A copy of sheetRows and what it needs from src/domain/shiftRequest.ts without imports, so Deno can load it;
// src/domain/requestSheets.test.ts checks that both give the same rows. Change both together.

export type Shift = 'early' | 'middle' | 'late'

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

export type EarlyChoice = 'full' | 'morning' | 'afternoon'
export type MiddleChoice = 'ok' | 'from_1730'
export type LateChoice = 'ok' | 'from_2200'

export interface DayChoice {
  early?: EarlyChoice
  early_until_1730?: boolean
  middle?: MiddleChoice
  late?: LateChoice
}

/** Exact wording of the workbook sheets. */
export const SHEET_VALUE = {
  early: { full: '出勤可（7-17）', morning: '7-11のみ可', afternoon: '11-17のみ可' },
  early_until_1730: '17:30まで勤務可',
  middle: { ok: '出勤可', from_1730: '出勤可（17:30～）' },
  late: { ok: '出勤可', from_2200: '22:00出勤可' },
} as const

export const SHEET_NAME: Record<Shift, string> = { early: '早番希望', middle: '中番希望', late: '遅番希望' }

export type YesNoUnknown = 'no' | 'yes' | 'unknown'

export interface ShiftAnswers {
  message: string
  homeTrip: YesNoUnknown
  homeTripWhen: string
  paidLeave: 'none' | 'want'
  /** 有給休暇 days (YYYY-MM-DD), chosen one by one or as a run of days; never a day marked 出勤できる */
  paidLeaveDays: string[]
  paidLeaveComment: string
  /** free text (requests sent before 2026-10-15) */
  schoolHoliday: string
  /** 学校の長期休暇 (may run into other months) */
  schoolHolidayHas: 'no' | 'yes'
  schoolHolidayFrom: string
  schoolHolidayTo: string
  /** 誓約: the period is true; a school certificate can be shown when asked */
  schoolHolidayPledge: boolean
  resign: 'no' | 'yes'
  resignWhen: string
  checkedNotice: boolean
  checkedIrregular: boolean
}

export const EMPTY_ANSWERS: ShiftAnswers = {
  message: '',
  homeTrip: 'no',
  homeTripWhen: '',
  paidLeave: 'none',
  paidLeaveDays: [],
  paidLeaveComment: '',
  schoolHoliday: '',
  schoolHolidayHas: 'no',
  schoolHolidayFrom: '',
  schoolHolidayTo: '',
  schoolHolidayPledge: false,
  resign: 'no',
  resignWhen: '',
  checkedNotice: false,
  checkedIrregular: false,
}

const ANSWER_VALUE = {
  homeTrip: { no: 'いいえ、ありません。', yes: 'はい、あります。', unknown: 'わからない' },
  paidLeave: { none: 'なし', want: '有給休暇の取得を希望する' },
  resign: { no: 'いいえ。まだ退職予定はありません。', yes: 'はい。退職予定があります。' },
  checked: '確認しました。',
} as const

/** Question rows (column A) as in the sheets. */
export const QUESTIONS_JA = [
  'シフトのことで\u3000つたえたいこと',
  '一時帰国の予定（よてい）はありますか？',
  'いつ一時帰国しますか？（例：4/30～5/5）',
  '有給希望',
  'コメント（日数など）',
  '学校の長期休暇期間',
  '退職（金龍アルバイトを辞める）予定はありますか？',
  '退職予定月日\u3000または\u3000退職時期',
  '↑\u3000「会社への届け出について」を確認しましたか？',
  '↑\u3000「イレギュラー対応シート」の記入について」を確認しましたか？',
]

/** 2026/12/20〜2027/1/10 */
export function formatPeriod(from: string, to: string): string {
  const f = (d: string) => `${d.slice(0, 4)}/${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
  return from && to ? `${f(from)}〜${f(to)}` : ''
}

/** "10/5、10/12〜10/14" — runs of consecutive days joined. */
export function formatDayRanges(dates: string[]): string {
  const xs = [...new Set(dates)].sort()
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
  const parts: string[] = []
  let start = xs[0]
  let prev = xs[0]
  for (const d of [...xs.slice(1), null]) {
    if (d && addDays(prev!, 1) === d) {
      prev = d
      continue
    }
    if (start) parts.push(start === prev ? md(start) : `${md(start)}〜${md(prev!)}`)
    start = d ?? undefined
    prev = d ?? undefined
  }
  return parts.join('、')
}

/** All dates of a month ('YYYY-MM-01'). */
export function monthDates(month: string): string[] {
  const out: string[] = []
  for (let d = month; d.slice(0, 7) === month.slice(0, 7); d = addDays(d, 1)) out.push(d)
  return out
}

const WD_JA = ['日', '月', '火', '水', '木', '金', '土']

/** Row label as in the sheets: "10月 [1日\u3000(木)]". */
export function sheetDayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}月 [${Number(date.slice(8, 10))}日\u3000(${WD_JA[weekdayOf(date)]})]`
}

/** Cell value for one day and one shift ('' = not available). */
export function sheetCell(shift: Shift, day: DayChoice | undefined): string {
  if (!day) return ''
  if (shift === 'early') {
    const parts = [day.early ? SHEET_VALUE.early[day.early] : '', day.early_until_1730 ? SHEET_VALUE.early_until_1730 : ''].filter(Boolean)
    return parts.join(', ')
  }
  if (shift === 'middle') return day.middle ? SHEET_VALUE.middle[day.middle] : ''
  return day.late ? SHEET_VALUE.late[day.late] : ''
}

export function answerCells(a: ShiftAnswers): string[] {
  return [
    a.message,
    ANSWER_VALUE.homeTrip[a.homeTrip],
    a.homeTripWhen,
    ANSWER_VALUE.paidLeave[a.paidLeave],
    [a.paidLeave === 'want' && a.paidLeaveDays?.length ? `${formatDayRanges(a.paidLeaveDays)}（${a.paidLeaveDays.length}日）` : '', a.paidLeaveComment].filter(Boolean).join(' '),
    a.schoolHolidayHas === 'yes' && a.schoolHolidayFrom
      ? `${formatPeriod(a.schoolHolidayFrom, a.schoolHolidayTo)}${a.schoolHolidayPledge ? '（誓約済み・証明書提出可）' : ''}`
      : a.schoolHoliday,
    ANSWER_VALUE.resign[a.resign],
    a.resignWhen,
    a.checkedNotice ? ANSWER_VALUE.checked : '',
    a.checkedIrregular ? ANSWER_VALUE.checked : '',
  ]
}

export interface ExportRequest {
  name: string
  email: string
  submittedAt: string // shown as given (already Tokyo time)
  shifts: Shift[]
  days: Record<string, DayChoice>
  answers: ShiftAnswers
}

/**
 * One sheet in the workbook layout: one column per person, rows = タイムスタンプ / メールアドレス /
 * 名前 / one row per day / the extra questions.
 */
export function sheetRows(shift: Shift, month: string, requests: ExportRequest[]): string[][] {
  const people = requests.filter((r) => r.shifts.includes(shift))
  const rows: string[][] = [
    ['タイムスタンプ', ...people.map((p) => p.submittedAt)],
    ['メールアドレス', ...people.map((p) => p.email)],
    ['名前', ...people.map((p) => p.name)],
    ...monthDates(month).map((d) => [sheetDayLabel(d), ...people.map((p) => sheetCell(shift, p.days[d]))]),
  ]
  QUESTIONS_JA.forEach((q, i) => rows.push([q, ...people.map((p) => answerCells({ ...EMPTY_ANSWERS, ...p.answers })[i] ?? '')]))
  return rows
}
