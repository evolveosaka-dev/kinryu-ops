// シフト表の自動取り込み: downloads the workbook shared from Office 365 (app_kv shift_workbook_url), reads the
// 早番 / 中番 / 遅番 sheets and imports the month through apply_shift_import (which keeps the list of changes).
// The link may be one file (:x:) or a folder (:f:, owner 2026-10-23): for a folder, this month's and next month's
// 「金龍YYYY年M月シフト.xlsm」 are looked up by name (in YYYY年/YYYY年M月/, YYYY年M月/ or the folder itself) and both
// are imported, so the link need not change every month and next month's table is in the app before it starts.
// The 販売杯数 workbook (app_kv sales_workbook_url) is read in the same run → apply_sales_import (daily_sales);
// each part has its own status, so one failing does not stop the other.
// シフト希望 (2026-12-22): when next month's workbook is in the folder, the requests sent in the app are written into its
// sheets 早番希望 / 中番希望 / 遅番希望 (_shared/requestWriteback.ts, from February 2027 on) — the only thing this function
// changes in a file. It runs as a call of its own (action requests) because of the CPU time limit per call.
// Months listed in app_kv shift_test_months (e.g. "2027-01", owner 2026-12-26): while the month's workbook has no shifts yet,
// 「金龍YYYY年M月シフト テスト用.xlsm」 is read instead; as soon as the real one has shifts it is used. Such a month is a call of
// its own too (action month). Every import also counts the people still missing (必要人数) → apply_open_shifts (足りない日の募集).
// Approved 足りない日の応募 (action cells, every minute while one waits; owner 2026-12-26): the person's cell in 早番 / 中番 / 遅番 is
// written into the workbook the month was last imported from (_shared/shiftCells.ts, one cell, under check-out).
// Daily at 6:00 JST via pg_cron (x-cron-secret), or by a manager (今すぐ取り込む).
import { deflateSync, strFromU8, unzipSync } from 'npm:fflate@0.8.2'
import { kvGet, kvSet } from '../_shared/google.ts'
import { adminClient, env, HttpError, requireUser, serve } from '../_shared/http.ts'
import { EXTRA_SHEETS, extractPayrollSource, PAY_SHEETS } from '../_shared/payrollWorkbook.ts'
import type { ExportRequest } from '../_shared/requestSheets.ts'
import { WRITE_FROM, writeRequests, type WriteResult } from '../_shared/requestWriteback.ts'
import { openSlots } from '../_shared/openShifts.ts'
import { parseSalesSheet, SALES_SHEET } from '../_shared/salesWorkbook.ts'
import { patchWorkbook, type CellEdit, type CellState } from '../_shared/shiftCells.ts'
import { downloadFromFolder, editLocked, enc, FileBusy, openFolder, releaseLock, rest, type Folder } from '../_shared/sharepoint.ts'
import { parseNeeds, parseSharedStrings, parseWorkbook, sheetPaths, SHIFT_SHEETS, type Shift } from '../_shared/shiftWorkbook.ts'

/** A OneDrive / SharePoint share link → the file bytes. The link answers with a redirect that sets the cookie
 *  (FedAuth) the download needs, so redirects are followed by hand, carrying the cookies. */
async function download(shareUrl: string): Promise<Uint8Array> {
  const u = new URL(shareUrl)
  u.searchParams.set('download', '1')
  let url = u.toString()
  const cookies = new Map<string, string>()
  for (let hop = 0; hop < 6; hop++) {
    const res = await fetch(url, {
      redirect: 'manual',
      headers: cookies.size ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {},
    })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair!.indexOf('=')
      if (i > 0) cookies.set(pair!.slice(0, i).trim(), pair!.slice(i + 1).trim())
    }
    const next = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && next) {
      await res.body?.cancel()
      url = new URL(next, url).toString()
      continue
    }
    if (!res.ok) throw new HttpError(502, `download failed: HTTP ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new HttpError(502, 'download is not an Excel file (link expired or not shared?)')
    return bytes
  }
  throw new HttpError(502, 'download failed: too many redirects')
}

const halfWidth = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

/** 「金龍YYYY年M月シフト.xlsm」 (or its 「 テスト用」 copy) of a month inside the shared folder (server-relative path), or null. */
async function findMonthFile(f: Folder, month: string, test = false): Promise<string | null> {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7))
  for (const dir of [`${f.path}/${y}年/${y}年${m}月`, `${f.path}/${y}年${m}月`, f.path]) {
    const res = await rest(f, `GetFolderByServerRelativeUrl('${enc(dir)}')/Files`)
    if (!res.ok) {
      await res.body?.cancel()
      continue
    }
    const files = ((await res.json()) as { value?: { Name: string; ServerRelativeUrl: string }[] }).value ?? []
    const hit = files.find((x) => {
      const n = halfWidth(x.Name).match(test ? /^金龍\s*(\d{4})年\s*(\d{1,2})月シフト\s*テスト用\.(xlsm|xlsx)$/ : /^金龍\s*(\d{4})年\s*(\d{1,2})月シフト\.(xlsm|xlsx)$/)
      return n && Number(n[1]) === y && Number(n[2]) === m
    })
    if (hit) return hit.ServerRelativeUrl
  }
  return null
}

/** Tokyo month (YYYY-MM-01) of now, shifted by n months. */
const tokyoMonth = (n = 0) => {
  const d = new Date(Date.now() + 9 * 3600_000)
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 8) + '01'
}

/** The shift sheets (→ shift_assignments) and the sheets the payroll reads (→ payroll_sources). */
function readWorkbook(bytes: Uint8Array) {
  const base = unzipSync(bytes, { filter: (f) => ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml'].includes(f.name) })
  const text = (name: string, files: Record<string, Uint8Array>) => (files[name] ? strFromU8(files[name]!) : '')
  const paths = sheetPaths(text('xl/workbook.xml', base), text('xl/_rels/workbook.xml.rels', base))
  const names = [...Object.values(SHIFT_SHEETS), ...Object.values(PAY_SHEETS).map((p) => p.kintai), ...EXTRA_SHEETS]
  const wanted = new Set(names.flatMap((n) => (paths[n] ? [paths[n]!] : [])))
  const sheetFiles = unzipSync(bytes, { filter: (f) => wanted.has(f.name) })
  const sheets: Record<string, string> = {}
  for (const name of names) if (paths[name]) sheets[name] = text(paths[name]!, sheetFiles)
  const sharedStrings = text('xl/sharedStrings.xml', base)
  return { shifts: parseWorkbook({ sharedStrings, sheets }), sharedStrings, sheets }
}

/** 販売杯数: the ★拝数入力シート figures since 2025 → daily_sales; result in app_kv sales_sync_status. */
async function syncSales(admin: ReturnType<typeof adminClient>, at: string) {
  try {
    const url = await kvGet(admin, 'sales_workbook_url')
    if (!url) return null
    const bytes = await download(url)
    const base = unzipSync(bytes, { filter: (f) => ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml'].includes(f.name) })
    const text = (name: string, files: Record<string, Uint8Array>) => (files[name] ? strFromU8(files[name]!) : '')
    const path = sheetPaths(text('xl/workbook.xml', base), text('xl/_rels/workbook.xml.rels', base))[SALES_SHEET]
    if (!path) throw new HttpError(422, `missing sheet: ${SALES_SHEET}`)
    const sheet = text(path, unzipSync(bytes, { filter: (f) => f.name === path }))
    const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
    const parsed = parseSalesSheet(sheet, parseSharedStrings(text('xl/sharedStrings.xml', base)), '2025-01-01', today)
    if (parsed.columns !== 6) throw new HttpError(422, `the sheet has ${parsed.columns} of the 6 columns ⑤早番…①遅番`)
    const { data, error } = await admin.rpc('apply_sales_import', { p_rows: parsed.rows })
    if (error) throw new HttpError(500, error.message)
    const last = parsed.rows.at(-1)?.date ?? null
    const result = { at, ok: true, last, ...(data as Record<string, unknown>) }
    await kvSet(admin, 'sales_sync_status', JSON.stringify(result))
    return result
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 300)
    console.error('sales sync', err)
    await kvSet(admin, 'sales_sync_status', JSON.stringify({ at, ok: false, error: message }))
    return { ok: false, error: message }
  }
}

serve(async (req) => {
  const admin = adminClient()
  const cronSecret = req.headers.get('x-cron-secret')
  const body = (await req.json().catch(() => ({}))) as { action?: string; month?: string; by?: string | null }
  let by: string | null = null
  if (cronSecret) {
    if (cronSecret !== env('SHEETS_SYNC_SECRET')) throw new HttpError(401, 'bad cron secret')
    if (body.action === 'requests') return await syncRequests(admin, body.month ?? '')
    if (body.action === 'cells') return await writeCells(admin)
    if (body.action === 'month') return await importTestMonth(admin, body.month ?? '', body.by ?? null)
  } else {
    const caller = await requireUser(req, admin)
    if (!caller.isManager) throw new HttpError(403, 'managers only')
    if (caller.isTestAccount) throw new HttpError(403, 'test account: read only')
    by = caller.id
  }
  const at = new Date().toISOString()
  const sales = await syncSales(admin, at)
  try {
    const url = await kvGet(admin, 'shift_workbook_url')
    if (!url) throw new HttpError(400, 'no share link set')
    if (!/\/:f:\//.test(url)) {
      // one file
      const one = await importBook(admin, await download(url), by, null)
      const result = { at, ok: true, ...one, months: [{ ok: true, found: true, ...one }] }
      await kvSet(admin, 'shift_sync_status', JSON.stringify(result))
      return { ...result, sales }
    }
    // a folder: this month and next month, each on its own (next month may not exist yet)
    const folder = await openFolder(url)
    const months: MonthResult[] = []
    const testMonths = ((await kvGet(admin, 'shift_test_months')) ?? '').split(',').map((m) => m.trim())
    for (const month of [tokyoMonth(0), tokyoMonth(1)]) {
      try {
        if (testMonths.includes(month.slice(0, 7))) {
          months.push(await callSelf<MonthResult>({ action: 'month', month, by }))
          continue
        }
        const file = await findMonthFile(folder, month)
        if (!file) {
          months.push({ month, ok: month !== tokyoMonth(0), found: false })
          continue
        }
        months.push({ ok: true, found: true, file: file.split('/').pop(), ...(await importBook(admin, await downloadFromFolder(folder, file), by, month, file)) })
      } catch (err) {
        console.error('shift month', month, err)
        months.push({ month, ok: false, found: true, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) })
      }
    }
    const next = months.find((m) => m.month === tokyoMonth(1))
    if (next?.found && next.month >= WRITE_FROM) next.requests = await callRequests(next.month)
    const cur = months[0]!
    const result = {
      at,
      ok: months.every((m) => m.ok),
      month: cur.month,
      rows: months.reduce((a, m) => a + (m.rows ?? 0), 0),
      changes: months.reduce((a, m) => a + (m.changes ?? 0), 0),
      payroll: cur.payroll,
      ...(months.every((m) => m.ok) ? {} : { error: months.filter((m) => !m.ok).map((m) => `${m.month.slice(0, 7)}: ${m.error ?? 'file not found'}`).join(' / ') }),
      months,
    }
    await kvSet(admin, 'shift_sync_status', JSON.stringify(result))
    return { ...result, sales }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await kvSet(admin, 'shift_sync_status', JSON.stringify({ at, ok: false, error: message.slice(0, 300) }))
    throw err
  }
})

interface MonthResult {
  month: string
  ok: boolean
  found: boolean
  file?: string
  rows?: number
  changes?: number
  payroll?: string
  /** people still missing (足りない日の募集) */
  open?: number | string
  error?: string
  /** シフト希望 written into the workbook */
  requests?: WriteResult
}

/** A part of the run as a call of its own (CPU time limit per call). */
async function callSelf<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${env('SUPABASE_URL')}/functions/v1/shift-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cron-secret': env('SHEETS_SYNC_SECRET') },
    body: JSON.stringify(body),
  })
  const out = (await res.json()) as T & { error?: string }
  if (!res.ok) throw new Error((out.error ?? `HTTP ${res.status}`).slice(0, 200))
  return out
}

/** The write-back; a problem there never stops the import. */
async function callRequests(month: string): Promise<WriteResult> {
  try {
    return await callSelf<WriteResult>({ action: 'requests', month })
  } catch (err) {
    return { state: 'error', people: 0, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) }
  }
}

/** A month of shift_test_months: its workbook when that has shifts, else the テスト用 copy. */
async function importTestMonth(admin: ReturnType<typeof adminClient>, month: string, by: string | null): Promise<MonthResult> {
  if (!/^\d{4}-\d{2}-01$/.test(month)) throw new HttpError(400, 'bad month')
  const url = await kvGet(admin, 'shift_workbook_url')
  if (!url || !/\/:f:\//.test(url)) throw new HttpError(400, 'no folder link set')
  const folder = await openFolder(url)
  const files = { real: await findMonthFile(folder, month), test: await findMonthFile(folder, month, true) }
  const { data: last } = await admin.from('shift_import_log').select('rows').eq('month', month).order('imported_at', { ascending: false }).limit(1).maybeSingle()
  const before = Array.isArray(last?.rows) ? last.rows.length : 0
  for (const test of [false, true]) {
    const file = test ? files.test : files.real
    if (!file) continue
    const bytes = await downloadFromFolder(folder, file)
    const book = readWorkbook(bytes)
    if (book.shifts.rows.length === 0) continue
    // the real one is still being filled in: stay with the テスト用 copy as long as that exists
    if (!test && files.test && book.shifts.rows.length < before / 2) continue
    return { ok: true, found: true, file: file.split('/').pop(), ...(await importRead(admin, book, by, month, !test, file)) }
  }
  return { month, ok: month !== tokyoMonth(0), found: false }
}

/** The first month whose missing people are offered in the app. */
const OPEN_FROM = '2027-01-01'

const LOCK_KEY = 'shift_requests_lock'
const CELLS_LOCK_KEY = 'shift_cells_lock'

const zip = {
  unzip: (b: Uint8Array, wanted: (name: string) => boolean) => unzipSync(b, { filter: (f) => wanted(f.name) }),
  deflate: (b: Uint8Array) => deflateSync(b, { level: 4 }),
}

/** Approved / cancelled 応募 → their cells in the workbook. Nothing is lost when the file is open: tried again in 3 minutes. */
async function writeCells(admin: ReturnType<typeof adminClient>) {
  if ((await kvGet(admin, 'open_excel_write')) !== 'on') return { state: 'off' }
  if (await kvGet(admin, LOCK_KEY)) return { state: 'busy' } // シフト希望 are being written
  const { data, error } = await admin.rpc('claim_open_cells')
  if (error) throw new HttpError(500, error.message)
  const job = data as { month: string; edits: CellEdit[] } | null
  if (!job) return { state: 'none' }
  const finish = async (states: Record<string, CellState>, file: string | null, problem: string | null) => {
    const { error: fe } = await admin.rpc('finish_open_cells', { p_edits: job.edits, p_states: states, p_file: file, p_error: problem })
    if (fe) throw new HttpError(500, fe.message)
  }
  try {
    const url = await kvGet(admin, 'shift_workbook_url')
    if (!url || !/\/:f:\//.test(url)) throw new Error('no folder link set')
    const file = await kvGet(admin, `shift_month_file:${job.month}`)
    if (!file) throw new Error('the month was not imported yet')
    const folder = await openFolder(url)
    // a run that was cut off while it held the file: give it back first
    const left = await kvGet(admin, CELLS_LOCK_KEY)
    if (left) await releaseLock(folder, left)
    await kvSet(admin, CELLS_LOCK_KEY, file)
    let states: Record<string, CellState> = {}
    let sent: Uint8Array | null = null
    try {
      await editLocked(
        folder,
        file,
        (now) => {
          const r = patchWorkbook(now, job.edits, zip)
          states = r.states
          sent = r.bytes
          return r.bytes
        },
        // SharePoint may rewrite document properties: then every cell must read back as wanted
        (saved) => {
          if (sent && saved.length === sent.length && saved.every((x, i) => x === sent![i])) return true
          const decided = job.edits.filter((e) => states[e.id])
          const again = patchWorkbook(saved, decided, zip)
          return again.bytes === null && decided.every((e) => again.states[e.id] === states[e.id])
        },
      )
    } finally {
      await kvSet(admin, CELLS_LOCK_KEY, '')
    }
    await finish(states, file, null)
    return { state: 'ok', states: Object.values(states) }
  } catch (err) {
    const message = err instanceof FileBusy ? 'busy' : err instanceof Error ? err.message : String(err)
    if (!(err instanceof FileBusy)) console.error('shift cells', err)
    await finish({}, null, message)
    return { state: 'retry', error: message }
  }
}

async function syncRequests(admin: ReturnType<typeof adminClient>, month: string): Promise<WriteResult> {
  if (!/^\d{4}-\d{2}-01$/.test(month) || month < WRITE_FROM) throw new HttpError(400, 'bad month')
  const url = await kvGet(admin, 'shift_workbook_url')
  if (!url || !/\/:f:\//.test(url)) throw new HttpError(400, 'no folder link set')
  const folder = await openFolder(url)
  // a run that was cut off while it held the file: give it back first
  const left = await kvGet(admin, LOCK_KEY)
  if (left) {
    await releaseLock(folder, left)
    await kvSet(admin, LOCK_KEY, '')
  }
  const file = await findMonthFile(folder, month)
  if (!file) return { state: 'none', people: 0 }
  if (await kvGet(admin, CELLS_LOCK_KEY)) return { state: 'busy', people: 0 } // a 応募 is being written: next run
  const { data, error } = await admin
    .from('shift_requests')
    .select('shifts, days, answers, submitted_at, updated_at, profiles!inner(display_name, roster_name, email, status, is_test_account)')
    .eq('month', month)
    .eq('profiles.status', 'active')
    .eq('profiles.is_test_account', false)
    .order('submitted_at')
  if (error) throw new HttpError(500, error.message)
  const requests = (data ?? []).map((r): ExportRequest => {
    const p = r.profiles as unknown as { display_name: string; roster_name: string | null; email: string | null }
    return {
      name: p.roster_name ?? p.display_name,
      email: p.email ?? '',
      submittedAt: new Date(new Date(r.updated_at).getTime() + 9 * 3600_000).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/'),
      shifts: r.shifts,
      days: r.days,
      answers: r.answers,
    }
  })
  const key = `shift_requests_written:${month}`
  const last = await kvGet(admin, key)
  await kvSet(admin, LOCK_KEY, file)
  const { sheets, ...result } = await writeRequests(folder, file, await downloadFromFolder(folder, file), month, requests, last ? JSON.parse(last) : null, zip)
  await kvSet(admin, LOCK_KEY, '')
  if (sheets) await kvSet(admin, key, JSON.stringify(sheets))
  return result
}

/** Imports one monthly workbook (shifts + the payroll sheets); `expect` = the month its file name says. */
async function importBook(admin: ReturnType<typeof adminClient>, bytes: Uint8Array, by: string | null, expect: string | null, file: string | null = null) {
  return await importRead(admin, readWorkbook(bytes), by, expect, true, file)
}

/** `pay` = also keep the payroll sheets (not from a テスト用 copy). */
async function importRead(admin: ReturnType<typeof adminClient>, book: ReturnType<typeof readWorkbook>, by: string | null, expect: string | null, pay: boolean, file: string | null) {
  const wb = book.shifts
  if (expect && expect > tokyoMonth(0) && wb.rows.length === 0 && !wb.missingSheets.length) {
    // next month's workbook was just made: the shifts are not typed in yet
    const { count } = await admin.from('shift_import_log').select('id', { count: 'exact', head: true }).eq('month', expect)
    if (!count) return { month: expect, rows: 0, changes: 0, payroll: 'ok' }
  }
  if (!wb.month || wb.rows.length === 0) throw new HttpError(422, 'no shifts found in the workbook')
  if (wb.missingSheets.length) throw new HttpError(422, `missing sheets: ${wb.missingSheets.join(', ')}`)
  if (expect && wb.month !== expect) throw new HttpError(422, `the workbook is for ${wb.month.slice(0, 7)}, not ${expect.slice(0, 7)}`)
  // refuse a workbook that lost most of the month (half-saved file, wrong sheet)
  const { data: last } = await admin.from('shift_import_log').select('rows').eq('month', wb.month).order('imported_at', { ascending: false }).limit(1).maybeSingle()
  const before = Array.isArray(last?.rows) ? last.rows.length : 0
  if (before > 0 && wb.rows.length < before / 2) throw new HttpError(422, `only ${wb.rows.length} shifts (before: ${before}); not imported`)
  // cells of approved 応募: what the workbook says about them; one cancelled a moment ago is not imported again
  if (file && wb.month >= OPEN_FROM) {
    const { data: drop, error: de } = await admin.rpc('open_cells_before_import', { p_month: wb.month, p_file: file, p_rows: wb.rows })
    if (de) throw new HttpError(500, de.message)
    const gone = new Set((drop as { roster_name: string; business_date: string; shift: string }[]).map((d) => `${d.business_date}|${d.shift}|${d.roster_name}`))
    if (gone.size) wb.rows = wb.rows.filter((r) => !gone.has(`${r.business_date}|${r.shift}|${r.roster_name}`))
    await kvSet(admin, `shift_month_file:${wb.month}`, file)
  }
  const { data, error } = await admin.rpc('apply_shift_import', { p_month: wb.month, p_rows: wb.rows, p_source: 'office365', p_by: by })
  if (error) throw new HttpError(500, error.message)
  // 足りない日の募集; a problem here does not stop the import either
  let open: number | string | undefined
  if (wb.month >= OPEN_FROM) {
    try {
      const strings = parseSharedStrings(book.sharedStrings)
      const needs = (Object.entries(SHIFT_SHEETS) as [Shift, string][]).flatMap(([shift, name]) => parseNeeds(book.sheets[name]!, strings, shift))
      if (needs.length === 0) throw new Error('column 必要人数 not found')
      const { data: places, error: oe } = await admin.rpc('apply_open_shifts', { p_month: wb.month, p_rows: openSlots(wb.rows, needs) })
      if (oe) throw new Error(oe.message)
      open = places as number
    } catch (err) {
      open = (err instanceof Error ? err.message : String(err)).slice(0, 200)
      console.error('open shifts', err)
    }
  }
  if (!pay) return { month: wb.month, rows: data.rows as number, changes: data.changes as number, payroll: 'ok', open }
  // 給与計算の元データ (System Admin only); a problem here does not stop the shift import
  let payroll: string = 'ok'
  try {
    const pay = extractPayrollSource({ sharedStrings: book.sharedStrings, sheets: book.sheets })
    const { error: pe } = await admin.from('payroll_sources').upsert({ month: pay.month, data: pay, source: 'office365', imported_at: new Date().toISOString() })
    if (pe) throw new Error(pe.message)
  } catch (err) {
    payroll = (err instanceof Error ? err.message : String(err)).slice(0, 200)
    console.error('payroll source', err)
  }
  return { month: wb.month, rows: data.rows as number, changes: data.changes as number, payroll, open }
}
