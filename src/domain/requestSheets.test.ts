import { deflateSync, strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import * as server from '../../supabase/functions/_shared/requestSheets'
import { crc32, isFree, readGrid, replaceParts, sameGrid, writeGrid } from '../../supabase/functions/_shared/requestWorkbook'
import { applySheets, decide, readRequestSheets, wantedSheets, type Zip } from '../../supabase/functions/_shared/requestWriteback'
import * as app from './shiftRequest'

const zip: Zip = { unzip: (b, wanted) => unzipSync(b, { filter: (f) => wanted(f.name) }), deflate: (b) => deflateSync(b) }
const base = { submittedAt: '2027/01/05 10:00', answers: { ...app.EMPTY_ANSWERS, checkedNotice: true, checkedIrregular: true } }
const requests: app.ExportRequest[] = [
  {
    ...base,
    name: '山田 <太郎> & 花子',
    email: 'a@example.com',
    shifts: ['early', 'late'],
    days: { '2027-02-01': { early: 'full', early_until_1730: true, late: 'ok' }, '2027-02-28': { early: 'morning', late: 'from_2200' } },
    answers: { ...base.answers, message: '一行目\n二行目', paidLeave: 'want', paidLeaveDays: ['2027-02-03', '2027-02-04'], schoolHolidayHas: 'yes', schoolHolidayFrom: '2027-02-10', schoolHolidayTo: '2027-04-01', schoolHolidayPledge: true, homeTrip: 'unknown', resign: 'yes', resignWhen: '3月' },
  },
  { ...base, name: '佐藤', email: 'b@example.com', shifts: ['early', 'middle'], days: { '2027-02-02': { early: 'afternoon', middle: 'from_1730' } } },
]

const cols = '<cols><col min="1" max="1" width="30" style="5"/><col min="2" max="16384" width="20" style="7"/></cols>'
const blank = `<worksheet><dimension ref="A1:B2"/>${cols}<sheetData><row r="1" spans="1:2" ht="20" customHeight="1"><c r="A1" s="3"/><c r="B1" s="4"/></row><row r="2" ht="9"/><row r="60"><c r="A60" s="9"/></row></sheetData><pageMargins left="1"/></worksheet>`
const workbook = (sheet = blank) =>
  zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="早番希望" r:id="r1"/><sheet name="中番希望" r:id="r2"/><sheet name="遅番希望" r:id="r3"/><sheet name="早番" r:id="r4"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8([1, 2, 3, 4].map((i) => `<Relationship Id="r${i}" Target="worksheets/sheet${i}.xml"/>`).join('')),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>手入力</t></si></sst>'),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
    'xl/worksheets/sheet2.xml': strToU8(blank),
    'xl/worksheets/sheet3.xml': strToU8('<worksheet><sheetData/></worksheet>'),
    'xl/worksheets/sheet4.xml': strToU8('<worksheet>other</worksheet>'),
    'xl/vbaProject.bin': new Uint8Array([1, 2, 3, 250]),
  })

describe('requestSheets (copy for the Edge Function)', () => {
  it('gives the same rows as the app export', () => {
    for (const s of ['early', 'middle', 'late'] as const)
      for (const m of ['2027-02-01', '2027-03-01']) expect(server.sheetRows(s, m, requests)).toEqual(app.sheetRows(s, m, requests))
    expect(server.SHEET_NAME).toEqual(app.SHEET_NAME)
  })
})

describe('writing the sheets', () => {
  it('reads back what it wrote and keeps the cell formats', () => {
    const rows = app.sheetRows('early', '2027-02-01', requests)
    const xml = writeGrid(blank, rows)
    expect(sameGrid(readGrid(xml, []), rows)).toBe(true)
    expect(xml).toContain('<c r="B1" s="4" t="inlineStr">')
    expect(xml).toContain('<c r="C1" s="7" t="inlineStr">') // new cell: the format of its column
    expect(xml).toContain('<row r="1" ht="20" customHeight="1">')
    expect(xml).toContain('<row r="60"><c r="A60" s="9"/></row></sheetData><pageMargins left="1"/>')
    expect([...xml.matchAll(/<row r="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([...Array.from({ length: rows.length }, (_, i) => i + 1), 60])
  })
  it('writing fewer people empties the old columns', () => {
    const fewer = app.sheetRows('early', '2027-02-01', [requests[1]!])
    expect(sameGrid(readGrid(writeGrid(writeGrid(blank, app.sheetRows('early', '2027-02-01', requests)), fewer), []), fewer)).toBe(true)
  })
  it('changes only the three sheets of the file', () => {
    const file = workbook()
    const want = wantedSheets('2027-02-01', requests)
    const next = applySheets(file, readRequestSheets(file, zip), want, zip)
    const a = unzipSync(file)
    const b = unzipSync(next)
    expect(Object.keys(b)).toEqual(Object.keys(a))
    for (const n of Object.keys(a)) if (!/sheet[123]\.xml/.test(n)) expect(b[n]).toEqual(a[n])
    expect(decide(readRequestSheets(next, zip).grids, want, null)).toBe('same')
    expect(strFromU8(b['xl/worksheets/sheet1.xml']!)).toContain('山田 &lt;太郎&gt; &amp; 花子')
  })
  it('crc32 and unknown parts', () => {
    expect(crc32(strToU8('123456789'))).toBe(0xcbf43926)
    expect(() => replaceParts(workbook(), { 'xl/none.xml': new Uint8Array() }, zip.deflate)).toThrow(/part not found/)
  })
})

describe('when to write', () => {
  const one = wantedSheets('2027-02-01', [requests[0]!])
  const two = wantedSheets('2027-02-01', requests)
  const read = (f: Uint8Array) => readRequestSheets(f, zip)
  it('an empty workbook, or one the app wrote before', () => {
    const f = workbook()
    expect(Object.values(read(f).grids).every(isFree)).toBe(true)
    expect(decide(read(f).grids, one, null)).toBe('write')
    const written = applySheets(f, read(f), one, zip)
    expect(decide(read(written).grids, two, one)).toBe('write')
  })
  it('never over what a person typed', () => {
    const typed = blank.replace('<c r="B1" s="4"/>', '<c r="B1" s="4" t="s"><v>0</v></c>')
    expect(decide(read(workbook(typed)).grids, one, null)).toBe('edited')
    const written = applySheets(workbook(), read(workbook()), one, zip)
    const grids = read(written).grids
    grids.early[5] = ['', '手で直した']
    expect(decide(grids, two, one)).toBe('edited')
    expect(decide(grids, one, one)).toBe('same') // notes by hand, no new request: nothing to do
  })
})
