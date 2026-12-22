// シフト希望 of the app → the workbook on Office 365 (owner 2026-12-22: automatic from the February 2027 workbook on).
// The sheets are only written when they are empty or still exactly what the app wrote last time; when a person has
// typed in them they are left alone and the managers are told.
import { sheetRows, SHEET_NAME, type ExportRequest, type Shift } from './requestSheets.ts'
import { isFree, readGrid, replaceParts, sameGrid, trimGrid, writeGrid, type Grid } from './requestWorkbook.ts'
import { editLocked, FileBusy, type Folder } from './sharepoint.ts'
import { parseSharedStrings, sheetPaths } from './shiftWorkbook.ts'

/** The first month the app writes (January 2027 was filled in by hand). */
export const WRITE_FROM = '2027-02-01'

export type WriteState = 'written' | 'same' | 'edited' | 'busy' | 'error' | 'none'
export interface WriteResult {
  state: WriteState
  people: number
  error?: string
}
/** fflate, passed in (npm: in Deno, the package in tests) */
export interface Zip {
  unzip: (b: Uint8Array, wanted: (name: string) => boolean) => Record<string, Uint8Array>
  deflate: (b: Uint8Array) => Uint8Array
}

const SHIFTS: Shift[] = ['early', 'middle', 'late']
type Sheets = Record<Shift, Grid>

export const wantedSheets = (month: string, requests: ExportRequest[]): Sheets =>
  Object.fromEntries(SHIFTS.map((s) => [s, trimGrid(sheetRows(s, month, requests))])) as Sheets

export function readRequestSheets(bytes: Uint8Array, zip: Zip) {
  const dec = new TextDecoder()
  const base = zip.unzip(bytes, (n) => ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml'].includes(n))
  const text = (n: string) => (base[n] ? dec.decode(base[n]) : '')
  const all = sheetPaths(text('xl/workbook.xml'), text('xl/_rels/workbook.xml.rels'))
  const strings = parseSharedStrings(text('xl/sharedStrings.xml'))
  const paths = {} as Record<Shift, string>
  for (const s of SHIFTS) {
    if (!all[SHEET_NAME[s]]) throw new Error(`missing sheet: ${SHEET_NAME[s]}`)
    paths[s] = all[SHEET_NAME[s]]!
  }
  const files = zip.unzip(bytes, (n) => Object.values(paths).includes(n))
  const xml = {} as Record<Shift, string>
  const grids = {} as Sheets
  for (const s of SHIFTS) {
    xml[s] = dec.decode(files[paths[s]]!)
    grids[s] = readGrid(xml[s], strings)
  }
  return { paths, xml, grids }
}

/** What to do with the sheets as they are now; `last` = what the app wrote last time. */
export function decide(now: Sheets, want: Sheets, last: Sheets | null): 'write' | 'same' | 'edited' {
  if (SHIFTS.every((s) => sameGrid(now[s], want[s]))) return 'same'
  if (SHIFTS.every((s) => isFree(now[s]) || sameGrid(now[s], want[s]) || (last && sameGrid(now[s], last[s])))) return 'write'
  // a person worked on the sheets: only a problem when requests changed after the last write
  return last && SHIFTS.every((s) => sameGrid(want[s], last[s])) ? 'same' : 'edited'
}

export function applySheets(bytes: Uint8Array, book: ReturnType<typeof readRequestSheets>, want: Sheets, zip: Zip): Uint8Array {
  const e = new TextEncoder()
  return replaceParts(bytes, Object.fromEntries(SHIFTS.filter((s) => !sameGrid(book.grids[s], want[s])).map((s) => [book.paths[s], e.encode(writeGrid(book.xml[s], want[s]))])), zip.deflate)
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export async function writeRequests(
  folder: Folder,
  path: string,
  bytes: Uint8Array,
  month: string,
  requests: ExportRequest[],
  last: Sheets | null,
  zip: Zip,
): Promise<WriteResult & { sheets?: Sheets }> {
  const people = requests.length
  if (!people) return { state: 'none', people }
  const want = wantedSheets(month, requests)
  const before = readRequestSheets(bytes, zip)
  const first = decide(before.grids, want, last)
  if (first !== 'write') return { state: first, people, ...(first === 'same' ? { sheets: want } : {}) }
  let sent: Uint8Array | null = null
  let under: 'write' | 'same' | 'edited' = 'write'
  try {
    await editLocked(
      folder,
      path,
      (now) => {
        // the server allows little CPU time: read the sheets again only when the file is not the one read before
        const book = sameBytes(now, bytes) ? before : readRequestSheets(now, zip)
        under = decide(book.grids, want, last)
        sent = under === 'write' ? applySheets(now, book, want, zip) : null
        return sent
      },
      (saved) => (sent !== null && sameBytes(saved, sent)) || decide(readRequestSheets(saved, zip).grids, want, null) === 'same',
    )
  } catch (err) {
    if (err instanceof FileBusy) return { state: 'busy', people }
    throw err
  }
  const state = under as 'write' | 'same' | 'edited'
  return { state: state === 'write' ? 'written' : state, people, ...(state === 'edited' ? {} : { sheets: want }) }
}

