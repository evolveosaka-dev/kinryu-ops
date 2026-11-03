import { describe, expect, it } from 'vitest'
import { daysInMonth, lastThreeMonths, leaveTotals, paidLeaveRows, type KotEmployee, type KotMonth } from './paidLeave'

const emp = (key: string, type = '2000', extra: Partial<KotEmployee> = {}): KotEmployee => ({
  key,
  code: key,
  last_name: 'テスト',
  first_name: key,
  type_code: type,
  type_name: type === '1000' ? '正社員' : 'パート・アルバイト',
  hired_date: null,
  resignation_date: null,
  ...extra,
})
const m = (key: string, month: string, days: number, hours: number, night = 0): KotMonth => ({
  employee_key: key,
  month,
  working_days: days,
  total_work_min: hours * 60,
  night_min: night * 60,
  paid_leave_days: 0,
})
const rates = [{ valid_from: '2026-01-01', normal: 1000, night: 1250 }]

describe('paid leave', () => {
  it('takes the three finished months before the reference month', () => {
    expect(lastThreeMonths('2026-11')).toEqual(['2026-08-01', '2026-09-01', '2026-10-01'])
    expect(lastThreeMonths('2026-02-15')).toEqual(['2025-11-01', '2025-12-01', '2026-01-01'])
    expect(daysInMonth('2026-02-01')).toBe(28)
  })

  it('uses A when it is higher than 60% of the daily wage', () => {
    // 3 × 20 days × 8 h = 480 h → 480,000 円; A = 480000 / 92 = 5217.39; B = 480000 / 60 × 0.6 = 4800
    const months = ['2026-08-01', '2026-09-01', '2026-10-01'].map((mo) => m('p', mo, 20, 160))
    const [r] = paidLeaveRows([emp('p')], months, [{ employee_key: 'p', as_of: '2026-10-31', code: 1, days: 10 }], rates, '2026-11')
    expect(r!.calendarDays).toBe(92)
    expect(r!.dayValue).toBe(5217)
    expect(r!.value).toBe(52170)
    expect(r!.check).toBeNull()
  })

  it('uses the 60% minimum for few long days, night hours at the night rate', () => {
    // 3 × 5 days × 8 h (2 h night each) → per month 30 h × 1000 + 10 h × 1250 = 42,500; sum 127,500
    const months = ['2026-08-01', '2026-09-01', '2026-10-01'].map((mo) => m('p', mo, 5, 40, 10))
    const [r] = paidLeaveRows([emp('p')], months, [{ employee_key: 'p', as_of: '2026-10-31', code: 1, days: 3 }], rates, '2026-11')
    expect(r!.wageSum).toBe(127500)
    expect(r!.a).toBeCloseTo(1385.87, 1)
    expect(r!.b).toBe(5100) // 127500 / 15 × 0.6
    expect(r!.dayValue).toBe(5100)
    expect(r!.value).toBe(15300)
  })

  it('puts two empty months in a row and resigned people into 要確認, out of the totals', () => {
    const months = [m('a', '2026-08-01', 18, 150), m('b', '2026-08-01', 10, 80), m('b', '2026-09-01', 1, 8), m('b', '2026-10-01', 2, 16)]
    const rows = paidLeaveRows(
      [emp('a'), emp('b'), emp('c', '2000', { resignation_date: '2026-12-31' })],
      months.concat([m('c', '2026-10-01', 10, 80)]),
      ['a', 'b', 'c'].map((k) => ({ employee_key: k, as_of: '2026-10-31', code: 1, days: 5 })),
      rates,
      '2026-11',
    )
    expect(rows.map((r) => r.check)).toEqual(['noWork', null, 'resigned'])
    const t = leaveTotals(rows)
    expect(t.people).toBe(1)
    expect(t.checkPeople).toBe(2)
    expect(t.checkDays).toBe(10)
  })

  it('counts a new hire from the 入社日 and does not flag the months before it', () => {
    // hired 2026-10-10: Aug / Sep left out, October from the 10th = 22 days
    const [r] = paidLeaveRows([emp('n', '2000', { hired_date: '2026-10-10' })], [m('n', '2026-10-01', 10, 60)], [{ employee_key: 'n', as_of: '2026-10-31', code: 1, days: 0 }], rates, '2026-11')
    expect(r!.check).toBeNull()
    expect(r!.months.map((u) => u.month)).toEqual(['2026-10-01'])
    expect(r!.calendarDays).toBe(22)
    expect(r!.dayValue).toBe(3600) // A = 60000 / 22 = 2727; B = 60000 / 10 × 0.6 = 3600
  })

  it('uses the pay really paid, and the rate of each month for the rest', () => {
    // Aug: KOT 給与 128,000; Sep: 給与計算 (Office 365) 120,000; Oct: estimate 100 h at the October rate
    const months = ['2026-08-01', '2026-09-01', '2026-10-01'].map((mo) => m('p', mo, 10, 100))
    const dated = [
      { valid_from: '2026-01-01', normal: 1200, night: 1500 },
      { valid_from: '2026-10-01', normal: 1235, night: 1544 },
    ]
    const [r] = paidLeaveRows([emp('p')], months, [{ employee_key: 'p', as_of: '2026-10-31', code: 1, days: 2 }], dated, '2026-11', [
      { kot_code: 'p', month: '2026-08-01', amount: 128000, source: 'kot' },
      { kot_code: 'p', month: '2026-09-01', amount: 120000, source: 'o365' },
    ])
    expect(r!.months.map((u) => u.source)).toEqual(['kot', 'o365', 'estimate'])
    expect(r!.months[2]!.wage).toBe(123500)
    expect(r!.wageSum).toBe(371500)
    expect(r!.dayValue).toBe(7430) // B = 371500 / 30 × 0.6
  })

  it('gives 正社員 days only', () => {
    const full = ['2026-08-01', '2026-09-01', '2026-10-01'].map((mo) => m('f', mo, 20, 160))
    const [r] = paidLeaveRows([emp('f', '1000')], full, [{ employee_key: 'f', as_of: '2026-10-31', code: 1, days: 13 }], rates, '2026-11')
    expect(r!.fulltime).toBe(true)
    expect(r!.dayValue).toBeNull()
    expect(leaveTotals([r!]).fulltimeDays).toBe(13)
  })
})
