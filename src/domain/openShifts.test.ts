import { describe, expect, it } from 'vitest'
import { openSlots, type Need } from '../../supabase/functions/_shared/openShifts'
import { parseNeeds, type ImportedRow, type Shift } from '../../supabase/functions/_shared/shiftWorkbook'

const row = (date: string, shift: Shift, mark: string, start: number, end: number, name = 'キタ'): ImportedRow => ({
  business_date: date, shift, roster_name: name, store_mark: mark, start_min: start * 60, end_min: end * 60, raw: '',
})
const need = (business_date: string, shift: Shift, total: number, trainees = 0): Need => ({ business_date, shift, total, trainees })
const text = (rows: ImportedRow[], n: Need) => openSlots(rows, [n]).map((s) => `${s.store_mark}${s.start_min / 60}-${s.end_min / 60}×${s.needed}`)

describe('people missing in the workbook', () => {
  const d = '2027-01-12' // Tuesday
  it('nothing when the day is full', () => {
    expect(text(['①', '①', '⑤', '⑤'].map((m) => row(d, 'middle', m, 17, 23)), need(d, 'middle', 4))).toEqual([])
  })
  it('middle: the store that is further below its number first', () => {
    expect(text([], need(d, 'middle', 7))).toEqual(['①17-23×3', '⑤17-23×4'])
    // ① has 5, ⑤ nobody, 6 needed: one person is missing in total (the others can move)
    expect(text([1, 2, 3, 4, 5].map(() => row(d, 'middle', '①', 17, 23)), need(d, 'middle', 6))).toEqual(['⑤17-23×1'])
  })
  it('early: whole day, afternoon only, morning only', () => {
    const half = [row(d, 'early', '①', 7, 17), row(d, 'early', '①', 7, 11), row(d, 'early', '⑤', 7, 17), row(d, 'early', '⑤', 11, 17)]
    expect(text(half, need(d, 'early', 4))).toEqual(['①11-17×1', '⑤7-11×1'])
    expect(text(half.slice(0, 3), need(d, 'early', 4))).toEqual(['①11-17×1', '⑤7-17×1'])
    // 11-16 is somebody in the afternoon
    expect(text([row(d, 'early', '①', 7, 17), row(d, 'early', '①', 7, 11), row(d, 'early', '①', 11, 16), row(d, 'early', '⑤', 7, 17), row(d, 'early', '⑤', 7, 17)], need(d, 'early', 4))).toEqual([])
  })
  it('late: two until 7:00, the third 23-5, on a normal Friday 22-5', () => {
    expect(text([], need('2027-01-09', 'late', 5))).toEqual(['①23-31×2', '①23-29×1', '⑤23-31×2'])
    expect(text([row('2027-01-08', 'late', '①', 23, 31), row('2027-01-08', 'late', '⑤', 23, 31), row('2027-01-08', 'late', '⑤', 23, 31)], need('2027-01-08', 'late', 5))).toEqual(['①23-31×1', '①22-29×1'])
    expect(text([], need('2027-01-01', 'late', 6))).toEqual(['①23-31×2', '①23-29×1', '⑤23-31×2', '⑤23-29×1'])
  })
  it('a trainee is not counted', () => {
    expect(text(['①', '①', '⑤', '⑤'].map((m) => row(d, 'middle', m, 17, 23)), need(d, 'middle', 4, 1))).toHaveLength(1)
  })
  it('reads 必要人数 and the 研修 column before it', () => {
    const strings = ['キタ', '研修', '研修\n10回', '必要人数', '過\n不足']
    const xml = `<row r="4"><c r="C4" t="s"><v>0</v></c><c r="D4" t="s"><v>1</v></c><c r="AZ4" t="s"><v>2</v></c><c r="BA4" t="s"><v>3</v></c><c r="BB4" t="s"><v>4</v></c></row>
      <row r="5"><c r="B5"><v>46388</v></c><c r="AZ5"><f>X</f><v>1</v></c><c r="BA5"><v>7</v></c></row>
      <row r="6"><c r="B6"><v>46389</v></c><c r="AZ6"><v>0</v></c><c r="BA6"><v>4</v></c></row>
      <row r="40"><c r="BA40"><v>9</v></c></row>`
    expect(parseNeeds(xml, strings, 'early')).toEqual([need('2027-01-01', 'early', 7, 1), need('2027-01-02', 'early', 4, 0)])
  })
})
