// Approved 足りない日の応募 → the person's cell in 早番 / 中番 / 遅番 of the monthly workbook (owner 2026-12-26).
// Only that one cell changes: an empty cell gets 「⑤17-23」, or a cell the app filled is emptied again. A cell with anything
// else in it, or a formula, is never touched (state conflict → a manager looks at it). All other parts of the file keep
// their bytes; workbook.xml only gets fullCalcOnLoad, so Excel counts every formula again when the file is opened.
import { replaceParts } from './requestWorkbook.ts'
import type { Zip } from './requestWriteback.ts'
import { parseSharedStrings, sheetPaths, SHIFT_SHEETS, type Shift } from './shiftWorkbook.ts'

export interface CellEdit {
  id: string
  action: 'add' | 'remove'
  business_date: string
  shift: Shift
  roster_name: string
  /** what the cell says, e.g. ⑤17-23 */
  value: string
}
export type CellState = 'done' | 'conflict' | 'no_column'

const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const colNo = (c: string) => [...c].reduce((a, x) => a * 26 + x.charCodeAt(0) - 64, 0)
const squeeze = (s: string) => s.replace(/\s/g, '')
const serial = (date: string) => String(Math.round((Date.parse(`${date}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000))

interface Cell {
  col: string
  row: number
  style: string | null
  text: string
  formula: boolean
  /** position in the sheet xml */
  at: number
  len: number
}

function readCells(xml: string, strings: string[]) {
  const cells = new Map<string, Cell>()
  const rowEnd = new Map<number, number>()
  const from = xml.indexOf('<sheetData>')
  const to = xml.indexOf('</sheetData>')
  if (from < 0 || to < 0) throw new Error('sheetData not found')
  const rowRe = /<row\b[^>]*?\br="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g
  rowRe.lastIndex = from
  for (let m = rowRe.exec(xml); m && m.index < to; m = rowRe.exec(xml)) {
    if (m[2] === undefined) continue
    const row = Number(m[1])
    if (row > 40) break
    const body = m.index + m[0].length - '</row>'.length - m[2].length
    rowEnd.set(row, body + m[2].length)
    for (const c of m[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const col = /\br="([A-Z]+)\d+"/.exec(c[1]!)?.[1]
      if (!col) continue
      const inner = c[2] ?? ''
      const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1]
      const text = /\bt="inlineStr"/.test(c[1]!)
        ? [...inner.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((x) => unesc(x[1]!)).join('')
        : v === undefined ? '' : /\bt="s"/.test(c[1]!) ? (strings[Number(v)] ?? '') : unesc(v)
      cells.set(`${col}${row}`, { col, row, style: /\bs="(\d+)"/.exec(c[1]!)?.[1] ?? null, text, formula: /<f\b/.test(inner), at: body + c.index, len: c[0].length })
    }
  }
  return { cells, rowEnd }
}

/** The format most cells with this content have, first in the same column, then in the whole table. */
function usualStyle(cells: Map<string, Cell>, people: Set<string>, col: string, test: (c: Cell) => boolean): string | null {
  for (const same of [true, false]) {
    const n = new Map<string, number>()
    for (const c of cells.values()) if (c.row >= 5 && c.row <= 35 && c.style && !c.formula && people.has(c.col) && (!same || c.col === col) && test(c)) n.set(c.style, (n.get(c.style) ?? 0) + 1)
    const best = [...n].sort((a, b) => b[1] - a[1])[0]
    if (best) return best[0]
  }
  return null
}

export function patchSheet(xml: string, strings: string[], edits: CellEdit[]): { xml: string; states: Record<string, CellState>; changed: number } {
  const { cells, rowEnd } = readCells(xml, strings)
  const states: Record<string, CellState> = {}
  const changes: { at: number; len: number; text: string }[] = []
  const people = new Map<string, string>()
  for (const c of cells.values()) if (c.row === 4 && c.text.trim() && !people.has(c.text.trim())) people.set(c.text.trim(), c.col)
  const columns = new Set(people.values())
  const taken = new Set<string>()
  for (const e of edits) {
    const col = people.get(e.roster_name)
    const row = [...cells.values()].find((c) => c.col === 'B' && c.row >= 5 && c.row <= 35 && c.text.split('.')[0] === serial(e.business_date))?.row
    if (!col || !row) {
      states[e.id] = 'no_column'
      continue
    }
    const ref = `${col}${row}`
    const now = cells.get(ref)
    const text = squeeze(now?.text ?? '')
    const same = text === squeeze(e.value)
    // two wishes for one cell (cancelled, then approved for the other store): the second one is for the next run
    if (taken.has(ref)) continue
    if (now?.formula || (text && !same)) {
      states[e.id] = 'conflict'
      continue
    }
    states[e.id] = 'done'
    taken.add(ref)
    if (e.action === 'add' ? same : !text) continue
    const style = usualStyle(cells, columns, col, e.action === 'add' ? (c) => squeeze(c.text) === squeeze(e.value) : (c) => !c.text) ?? now?.style
    const known = strings.indexOf(e.value)
    const attrs = `r="${ref}"${style ? ` s="${style}"` : ''}`
    const cell = e.action === 'remove' ? `<c ${attrs}/>` : known >= 0 ? `<c ${attrs} t="s"><v>${known}</v></c>` : `<c ${attrs} t="inlineStr"><is><t>${esc(e.value)}</t></is></c>`
    // a cell that is not in the row yet goes before the next column
    const after = now ? null : [...cells.values()].filter((c) => c.row === row && colNo(c.col) > colNo(col)).sort((a, b) => a.at - b.at)[0]
    changes.push(now ? { at: now.at, len: now.len, text: cell } : { at: after?.at ?? rowEnd.get(row)!, len: 0, text: cell })
  }
  let out = xml
  for (const c of changes.sort((a, b) => b.at - a.at)) out = out.slice(0, c.at) + c.text + out.slice(c.at + c.len)
  return { xml: out, states, changed: changes.length }
}

/** Excel counts all formulas again when it opens the file (their saved results are from before the change). */
export function recalcOnOpen(workbookXml: string): string {
  if (/<calcPr\b[^>]*\bfullCalcOnLoad="1"/.test(workbookXml)) return workbookXml
  if (!/<calcPr\b/.test(workbookXml)) throw new Error('calcPr not found')
  return workbookXml.replace(/<calcPr\b([^>]*?)\s*(\/?)>/, (_, a: string, end: string) => `<calcPr${a.replace(/\s+fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${end}>`)
}

/** The workbook with these cells changed (`bytes` null = nothing to change). */
export function patchWorkbook(bytes: Uint8Array, edits: CellEdit[], zip: Zip): { bytes: Uint8Array | null; states: Record<string, CellState> } {
  const dec = new TextDecoder()
  const enc = new TextEncoder()
  const base = zip.unzip(bytes, (n) => ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml'].includes(n))
  const text = (n: string) => (base[n] ? dec.decode(base[n]) : '')
  const paths = sheetPaths(text('xl/workbook.xml'), text('xl/_rels/workbook.xml.rels'))
  const strings = parseSharedStrings(text('xl/sharedStrings.xml'))
  const shifts = [...new Set(edits.map((e) => e.shift))]
  for (const s of shifts) if (!paths[SHIFT_SHEETS[s]]) throw new Error(`missing sheet: ${SHIFT_SHEETS[s]}`)
  const files = zip.unzip(bytes, (n) => shifts.some((s) => paths[SHIFT_SHEETS[s]] === n))
  const parts: Record<string, Uint8Array> = {}
  const states: Record<string, CellState> = {}
  for (const s of shifts) {
    const path = paths[SHIFT_SHEETS[s]]!
    const r = patchSheet(dec.decode(files[path]!), strings, edits.filter((e) => e.shift === s))
    Object.assign(states, r.states)
    if (r.changed) parts[path] = enc.encode(r.xml)
  }
  if (Object.keys(parts).length === 0) return { bytes: null, states }
  parts['xl/workbook.xml'] = enc.encode(recalcOnOpen(text('xl/workbook.xml')))
  return { bytes: replaceParts(bytes, parts, zip.deflate), states }
}
