// KING OF TIME → app (read only). The KOT WebAPI accepts only whitelisted IPs, so every call goes through the
// Make.com scenario 「金龍 KOT proxy」 (custom webhook → HTTP GET https://api.kingtime.jp/v1.0<path> with the
// API-key connection that holds the KOT token → webhook response). This function only knows the webhook URL
// (secret KOT_PROXY_URL); the KOT token never reaches Supabase.
// Nightly at 3:00 JST via pg_cron (x-cron-secret), or by a System Admin (今すぐ取り込む).
// KOT refuses calls 8:30–10:00 and 17:30–18:30 JST and wants one request at a time (~1 s apart).
import { kvSet } from '../_shared/google.ts'
import { adminClient, env, HttpError, requireUser, serve } from '../_shared/http.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** JST wall clock as minutes after midnight. */
function jstMinutes(d = new Date()): number {
  const j = new Date(d.getTime() + 9 * 3600_000)
  return j.getUTCHours() * 60 + j.getUTCMinutes()
}

function inBlackout(d = new Date()): boolean {
  const m = jstMinutes(d)
  return (m >= 510 && m < 600) || (m >= 1050 && m < 1110)
}

/** YYYY-MM of the JST month `offset` months from now. */
function jstMonth(offset: number): string {
  const j = new Date(Date.now() + 9 * 3600_000)
  const d = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth() + offset, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

let calls = 0
async function kot<T>(path: string): Promise<T> {
  if (!/^\/(company|working-types|divisions|employees|monthly-workings|yearly-workings|daily-workings|holiday-types)([/?]|$)/.test(path)) {
    throw new HttpError(400, `path not allowed: ${path}`)
  }
  if (calls++ > 0) await sleep(1100)
  const res = await fetch(env('KOT_PROXY_URL'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  })
  const text = await res.text()
  if (!res.ok) throw new HttpError(502, `KOT ${path}: HTTP ${res.status} ${text.slice(0, 200)}`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new HttpError(502, `KOT ${path}: not JSON (${text.slice(0, 120)})`)
  }
}

interface KotEmployee {
  key: string
  code: string
  lastName?: string
  firstName?: string
  divisionCode?: string
  divisionName?: string
  typeCode?: string
  typeName?: string
  hiredDate?: string
  resignationDate?: string
  allDayRegardingWorkInMinute?: number
}

interface KotHoliday {
  code: number
  name: string
  dayCount?: number
  minutes?: number
}

interface KotMonthly {
  employeeKey: string
  startDate?: string
  endDate?: string
  workingCount?: number
  workingdayCount?: number
  weekdayWorkingCount?: number
  weekdayWorkingdayCount?: number
  absentdayCount?: number
  lateCount?: number
  earlyLeaveCount?: number
  assigned?: number
  unassigned?: number
  overtime?: number
  night?: number
  nightUnassigned?: number
  nightOvertime?: number
  breakSum?: number
  holidaysObtained?: KotHoliday[]
  isClosing?: boolean
}

interface KotRemained {
  date: string
  employeeKey: string
  holidayRemained?: { day?: number; minutes?: number; code: number; name: string }[]
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const nightMin = (r: KotMonthly) => (n(r.night) ?? 0) + (n(r.nightUnassigned) ?? 0) + (n(r.nightOvertime) ?? 0)

serve(async (req) => {
  const admin = adminClient()
  const cronSecret = req.headers.get('x-cron-secret')
  if (cronSecret) {
    if (cronSecret !== env('SHEETS_SYNC_SECRET')) throw new HttpError(401, 'bad cron secret')
  } else {
    const caller = await requireUser(req, admin)
    const { data: ok } = await admin.from('profiles').select('role, is_test_account').eq('id', caller.id).single()
    if (ok?.role !== 'admin' || ok?.is_test_account) throw new HttpError(403, 'system admin only')
  }
  if (inBlackout()) throw new HttpError(409, 'KOT API is closed now (8:30–10:00 / 17:30–18:30 JST)')

  const at = new Date().toISOString()
  const body = await req.json().catch(() => ({})) as { months?: number }
  const monthsBack = Math.min(Math.max(body.months ?? 4, 1), 12)
  try {
    const company = await kot<{ settings?: { halfDayWorkingCount?: string } }>('/company')
    const halfDay = company.settings?.halfDayWorkingCount === 'halfDay'

    // employees (in service today)
    const emps = await kot<KotEmployee[]>('/employees?additionalFields=hiredDate,resignationDate,allDayRegardingWorkInMinute')
    const empRows = emps.map((e) => ({
      key: e.key,
      code: e.code,
      last_name: e.lastName ?? null,
      first_name: e.firstName ?? null,
      division_code: e.divisionCode ?? null,
      division_name: e.divisionName ?? null,
      type_code: e.typeCode ?? null,
      type_name: e.typeName ?? null,
      hired_date: e.hiredDate ?? null,
      resignation_date: e.resignationDate ?? null,
      day_contract_min: n(e.allDayRegardingWorkInMinute),
      raw: e,
      synced_at: at,
    }))
    if (empRows.length) {
      const { error } = await admin.from('kot_employees').upsert(empRows)
      if (error) throw new HttpError(500, error.message)
      // people KOT no longer lists as in service (退職日 passed) are hidden; hidden_at set by hand is kept
      const { error: he } = await admin
        .from('kot_employees')
        .update({ hidden_at: at, hidden_note: 'KING OF TIME: 在籍していません（退職）' })
        .is('hidden_at', null)
        .not('key', 'in', `(${empRows.map((e) => `"${e.key}"`).join(',')})`)
      if (he) console.error('hide left', he.message)
    }

    // monthly figures: this month + the months before
    let monthly = 0
    for (let i = -monthsBack; i <= 0; i++) {
      const ym = jstMonth(i)
      const rows = await kot<KotMonthly[]>(`/monthly-workings/${ym}`)
      const out = rows.map((r) => {
        const paid = (r.holidaysObtained ?? []).find((h) => h.code === 1)
        return {
          employee_key: r.employeeKey,
          month: `${ym}-01`,
          start_date: r.startDate ?? null,
          end_date: r.endDate ?? null,
          working_days: n(halfDay ? r.workingdayCount : r.workingCount),
          weekday_working_days: n(halfDay ? r.weekdayWorkingdayCount : r.weekdayWorkingCount),
          absent_days: n(r.absentdayCount),
          late_count: n(r.lateCount),
          early_leave_count: n(r.earlyLeaveCount),
          // KOT keeps night minutes apart from the day ones: total work = day (所定 + 所定外 + 残業) + night
          total_work_min: (n(r.assigned) ?? 0) + (n(r.unassigned) ?? 0) + (n(r.overtime) ?? 0) + nightMin(r),
          night_min: nightMin(r),
          break_min: n(r.breakSum),
          paid_leave_days: n(paid?.dayCount),
          paid_leave_min: n(paid?.minutes),
          is_closing: r.isClosing ?? null,
          raw: r,
          synced_at: at,
        }
      })
      if (out.length) {
        const { error } = await admin.from('kot_monthly').upsert(out)
        if (error) throw new HttpError(500, error.message)
      }
      monthly += out.length
    }

    // remaining leave at the end of last month per 雇用区分 (KOT refuses the running month: "future date is invalid")
    const types = await kot<{ code: string; name: string }[]>('/working-types')
    let balances = 0
    const ym = jstMonth(-1)
    for (const t of types) {
      const rows = await kot<KotRemained[]>(`/monthly-workings/holiday-remained/${encodeURIComponent(t.code)}/${ym}`)
      const out = rows.flatMap((r) =>
        (r.holidayRemained ?? []).map((h) => ({
          employee_key: r.employeeKey,
          as_of: r.date,
          code: h.code,
          name: h.name,
          days: n(h.day),
          minutes: n(h.minutes),
          synced_at: at,
        })),
      )
      if (out.length) {
        const { error } = await admin.from('kot_leave_balances').upsert(out)
        if (error) throw new HttpError(500, error.message)
      }
      balances += out.length
    }

    // new shift-table names ↔ KOT people (by 給与計算 code, else a unique name); manual links are kept
    const { data: linked, error: le } = await admin.rpc('refresh_kot_links')
    if (le) console.error('refresh_kot_links', le.message)

    const result = { at, ok: true, employees: empRows.length, monthly, balances, linked: linked ?? null, calls }
    await kvSet(admin, 'kot_sync_status', JSON.stringify(result))
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await kvSet(admin, 'kot_sync_status', JSON.stringify({ at, ok: false, error: message.slice(0, 300), calls }))
    throw err
  }
})
