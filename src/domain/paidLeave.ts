// 有給 (paid leave) from KING OF TIME: remaining days and an ESTIMATE of what they are worth (労基法 第12条 平均賃金).
// KOT's API has no pay amounts, so the wage of a month is estimated from KOT's hours × the 給与計算 unit rates:
//   月の賃金（推定） = (労働時間 − 深夜) × 通常時給 + 深夜 × 深夜時給
//   A = 3か月の賃金 ÷ 3か月の暦日数            (原則)
//   B = 3か月の賃金 ÷ 3か月の労働日数 × 60%     (最低保障: 時給・日給の人)
//   1日の金額 = max(A, B)（円未満切り捨て）, 推定額 = 残日数 × 1日の金額
// The 3 months are the last three finished months before `refMonth`.
// 正社員 have no hourly data here → days only. People with no work in two months in a row, or with a 退職日,
// go to 要確認 and are left out of the totals (owner 2026-11-03).

export interface KotEmployee {
  key: string
  code: string
  last_name: string | null
  first_name: string | null
  type_code: string | null
  type_name: string | null
  hired_date: string | null
  resignation_date: string | null
}

export interface KotMonth {
  employee_key: string
  month: string // YYYY-MM-01
  working_days: number | null
  total_work_min: number | null
  night_min: number | null
  paid_leave_days: number | null
}

export interface KotBalance {
  employee_key: string
  as_of: string
  code: number
  days: number | null
}

export interface LeaveRates {
  normal: number
  night: number
}

export const FULLTIME_TYPE = '1000'

export interface MonthUse {
  month: string
  calendarDays: number
  workDays: number
  workMin: number
  nightMin: number
  /** estimated wage of the month (yen, not rounded) */
  wage: number
  paidLeaveDays: number
}

export type CheckReason = 'resigned' | 'noWork'

export interface LeaveRow {
  emp: KotEmployee
  name: string
  fulltime: boolean
  balance: number | null
  asOf: string | null
  months: MonthUse[]
  wageSum: number
  calendarDays: number
  workDays: number
  /** 原則 A, 最低保障 B, the day value (null for 正社員 / no work) */
  a: number | null
  b: number | null
  dayValue: number | null
  /** balance × dayValue */
  value: number | null
  check: CheckReason | null
}

const pad = (n: number) => String(n).padStart(2, '0')

/** First days (YYYY-MM-01) of the three months before refMonth (YYYY-MM or YYYY-MM-DD), oldest first. */
export function lastThreeMonths(refMonth: string): string[] {
  const y = Number(refMonth.slice(0, 4))
  const m = Number(refMonth.slice(5, 7))
  return [3, 2, 1].map((k) => {
    const d = new Date(Date.UTC(y, m - 1 - k, 1))
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`
  })
}

export function daysInMonth(month: string): number {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
}

export function personName(e: Pick<KotEmployee, 'last_name' | 'first_name' | 'code'>): string {
  return [e.last_name, e.first_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || e.code
}

export function paidLeaveRows(emps: KotEmployee[], months: KotMonth[], balances: KotBalance[], rates: LeaveRates | null, refMonth: string): LeaveRow[] {
  const span = lastThreeMonths(refMonth)
  return emps.map((emp) => {
    const fulltime = emp.type_code === FULLTIME_TYPE
    const own = balances.filter((b) => b.employee_key === emp.key && b.code === 1).sort((x, y) => y.as_of.localeCompare(x.as_of))[0]
    // months that end before the 入社日 do not count; in the 入社 month only the days from 入社 count (労基法12条6項)
    const use: MonthUse[] = span.flatMap((month) => {
      const last = `${month.slice(0, 8)}${pad(daysInMonth(month))}`
      if (emp.hired_date && emp.hired_date > last) return []
      const from = emp.hired_date && emp.hired_date > month ? Number(emp.hired_date.slice(8, 10)) : 1
      const r = months.find((x) => x.employee_key === emp.key && x.month === month)
      const workMin = r?.total_work_min ?? 0
      const nightMin = Math.min(r?.night_min ?? 0, workMin)
      const wage = rates ? ((workMin - nightMin) / 60) * rates.normal + (nightMin / 60) * rates.night : 0
      return [{ month, calendarDays: daysInMonth(month) - from + 1, workDays: r?.working_days ?? 0, workMin, nightMin, wage, paidLeaveDays: r?.paid_leave_days ?? 0 }]
    })
    const wageSum = use.reduce((s, u) => s + u.wage, 0)
    const calendarDays = use.reduce((s, u) => s + u.calendarDays, 0)
    const workDays = use.reduce((s, u) => s + u.workDays, 0)
    const idle = use.some((u, i) => i > 0 && u.workDays === 0 && use[i - 1]!.workDays === 0)
    const check: CheckReason | null = emp.resignation_date ? 'resigned' : idle ? 'noWork' : null
    const priced = !fulltime && rates !== null && workDays > 0
    const a = priced ? wageSum / calendarDays : null
    const b = priced ? (wageSum / workDays) * 0.6 : null
    const dayValue = a !== null && b !== null ? Math.floor(Math.max(a, b)) : null
    const balance = own?.days ?? null
    return {
      emp,
      name: personName(emp),
      fulltime,
      balance,
      asOf: own?.as_of ?? null,
      months: use,
      wageSum,
      calendarDays,
      workDays,
      a,
      b,
      dayValue,
      value: dayValue !== null && balance !== null ? Math.round(balance * dayValue) : null,
      check,
    }
  })
}

export function leaveTotals(rows: LeaveRow[]) {
  const ok = rows.filter((r) => !r.check)
  return {
    people: ok.length,
    days: ok.reduce((s, r) => s + (r.balance ?? 0), 0),
    value: ok.reduce((s, r) => s + (r.value ?? 0), 0),
    fulltimeDays: ok.filter((r) => r.fulltime).reduce((s, r) => s + (r.balance ?? 0), 0),
    checkPeople: rows.length - ok.length,
    checkDays: rows.filter((r) => r.check).reduce((s, r) => s + (r.balance ?? 0), 0),
  }
}
