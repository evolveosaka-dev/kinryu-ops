import { deflateSync, strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { patchSheet, patchWorkbook, recalcOnOpen, type CellEdit } from '../../supabase/functions/_shared/shiftCells'
import { parseShiftSheet as serverParse } from '../../supabase/functions/_shared/shiftWorkbook'
import type { Zip } from '../../supabase/functions/_shared/requestWriteback'
import { parseShiftSheet } from './shiftImport'

const zip: Zip = { unzip: (b, wanted) => unzipSync(b, { filter: (f) => wanted(f.name) }), deflate: (b) => deflateSync(b) }
const strings = ['キタ', 'ミナミ', '⑤17-23', '①17-23', 'メモ', 'ヒガシ']
// 2027-01-01 = 46388; C キタ, D ミナミ, G ヒガシ; F = a formula column
const sheet = `<worksheet><sheetData><row r="4"><c r="C4" t="s"><v>0</v></c><c r="D4" t="s"><v>1</v></c><c r="G4" t="s"><v>5</v></c></row>
<row r="5" ht="32"><c r="B5" s="1"><f>B4+1</f><v>46388</v></c><c r="C5" s="20" t="s"><v>2</v></c><c r="D5" s="10"/><c r="F5" s="3"><f>COUNTA(C5:D5)</f><v>1</v></c></row>
<row r="6"><c r="B6" s="1"><f>B5+1</f><v>46389</v></c><c r="C6" s="10"/><c r="D6" s="21" t="s"><v>4</v></c><c r="G6" s="9"><f>C6</f><v></v></c></row></sheetData><mergeCells count="1"/></worksheet>`
const edit = (id: string, roster_name: string, day: string, value = '⑤17-23', action: 'add' | 'remove' = 'add'): CellEdit => ({ id, action, business_date: `2027-01-${day}`, shift: 'middle', roster_name, value })

describe('patchSheet', () => {
  it('fills only the empty cell, with the format such cells have', () => {
    const r = patchSheet(sheet, strings, [edit('a', 'ミナミ', '01')])
    expect(r.states).toEqual({ a: 'done' })
    expect(r.xml).toBe(sheet.replace('<c r="D5" s="10"/>', '<c r="D5" s="20" t="s"><v>2</v></c>'))
  })
  it('a text that is not in the file yet; both importers read it', () => {
    const r = patchSheet(sheet, strings, [edit('a', 'キタ', '02', '①22-5')])
    expect(r.xml).toContain('<c r="C6" s="10" t="inlineStr"><is><t>①22-5</t></is></c>')
    const rows = parseShiftSheet(r.xml, strings, 'middle')
    expect(rows).toEqual(serverParse(r.xml, strings, 'middle'))
    expect(rows).toContainEqual({ business_date: '2027-01-02', shift: 'middle', roster_name: 'キタ', store_mark: '①', start_min: 1320, end_min: 1740, raw: '①22-5' })
  })
  it('a cell missing in the row is put in column order', () => {
    const r = patchSheet(sheet, strings, [edit('a', 'ヒガシ', '01')])
    expect(r.xml).toContain('</f><v>1</v></c><c r="G5" s="20" t="s"><v>2</v></c></row>')
  })
  it('never touches other content, formulas, unknown names or days', () => {
    const r = patchSheet(sheet, strings, [edit('memo', 'ミナミ', '02'), edit('other', 'キタ', '01', '①17-23'), edit('formula', 'ヒガシ', '02'), edit('name', 'ニシ', '01'), edit('day', 'キタ', '09')])
    expect(r.states).toEqual({ memo: 'conflict', other: 'conflict', formula: 'conflict', name: 'no_column', day: 'no_column' })
    expect(r.xml).toBe(sheet)
  })
  it('already there = done; removing gives the empty format back', () => {
    expect(patchSheet(sheet, strings, [edit('a', 'キタ', '01')])).toEqual({ xml: sheet, states: { a: 'done' }, changed: 0 })
    const r = patchSheet(sheet, strings, [edit('a', 'キタ', '01', '⑤17-23', 'remove'), edit('b', 'ミナミ', '01', '⑤17-23', 'remove')])
    expect(r.states).toEqual({ a: 'done', b: 'done' })
    expect(r.xml).toBe(sheet.replace('<c r="C5" s="20" t="s"><v>2</v></c>', '<c r="C5" s="10"/>'))
    expect(patchSheet(sheet, strings, [edit('a', 'キタ', '01', '①17-23', 'remove')]).states).toEqual({ a: 'conflict' })
  })
  it('two wishes for one cell: the second waits', () => {
    const r = patchSheet(sheet, strings, [edit('a', 'キタ', '01', '⑤17-23', 'remove'), edit('b', 'キタ', '01', '①17-23')])
    expect(r.states).toEqual({ a: 'done' })
  })
})

describe('patchWorkbook', () => {
  const file = zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="早番" r:id="r1"/><sheet name="中番" r:id="r2"/></sheets><calcPr calcId="191028"/></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/>'),
    'xl/sharedStrings.xml': strToU8(`<sst>${strings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet>other</worksheet>'),
    'xl/worksheets/sheet2.xml': strToU8(sheet),
    'xl/vbaProject.bin': new Uint8Array([1, 2, 250]),
  })
  it('changes the one sheet and asks Excel to count again', () => {
    const r = patchWorkbook(file, [edit('a', 'ミナミ', '01')], zip)
    const a = unzipSync(file)
    const b = unzipSync(r.bytes!)
    expect(Object.keys(a).filter((n) => strFromU8(a[n]!, true) !== strFromU8(b[n]!, true))).toEqual(['xl/workbook.xml', 'xl/worksheets/sheet2.xml'])
    expect(strFromU8(b['xl/workbook.xml']!)).toContain('<calcPr calcId="191028" fullCalcOnLoad="1"/>')
    expect(patchWorkbook(r.bytes!, [edit('a', 'ミナミ', '01')], zip)).toEqual({ bytes: null, states: { a: 'done' } })
  })
  it('nothing to change = no new file; a missing sheet is an error', () => {
    expect(patchWorkbook(file, [edit('a', 'ミナミ', '02')], zip)).toEqual({ bytes: null, states: { a: 'conflict' } })
    expect(() => patchWorkbook(file, [{ ...edit('a', 'キタ', '01'), shift: 'late' }], zip)).toThrow(/missing sheet/)
    expect(recalcOnOpen('<calcPr calcId="1" fullCalcOnLoad="0"/>')).toBe('<calcPr calcId="1" fullCalcOnLoad="1"/>')
  })
})
