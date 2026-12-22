// Writes the シフト希望 of the app into the sheets 早番希望 / 中番希望 / 遅番希望 of the monthly shift workbook.
// Pure (no imports). Only those three sheet parts are replaced; every other part of the file (macros, formulas,
// other sheets) keeps its compressed bytes, so it cannot be changed by accident.

export type Grid = string[][]

const unesc = (s: string) =>
  s.replace(/&#(x?)([0-9a-fA-F]+);/g, (_, x: string, n: string) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const esc = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const colNo = (c: string) => [...c].reduce((a, x) => a * 26 + x.charCodeAt(0) - 64, 0)
const colName = (n: number): string => (n > 26 ? colName(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26))

const ROW = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g
const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
const refOf = (attrs: string) => /\br="([A-Z]*)(\d+)"/.exec(attrs)

function cellText(attrs: string, inner: string, strings: string[]): string {
  if (/<f\b/.test(inner)) return '=formula' // never expected here: counts as someone's content
  if (/\bt="inlineStr"/.test(attrs)) return [...inner.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => unesc(m[1]!)).join('')
  const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1]
  if (v === undefined) return ''
  return /\bt="s"/.test(attrs) ? (strings[Number(v)] ?? '') : unesc(v)
}

const clean = (s: string) => s.replace(/_x000D_/g, '').replace(/\r\n?/g, '\n').trim()

/** The values without empty rows / columns at the end, so that two grids can be compared. */
export function trimGrid(g: Grid): Grid {
  const rows = g.map((r) => {
    const x = Array.from(r, (c) => clean(c ?? ''))
    while (x.length && !x.at(-1)) x.pop()
    return x
  })
  while (rows.length && !rows.at(-1)!.length) rows.pop()
  return rows
}

export function readGrid(xml: string, strings: string[]): Grid {
  const out: Grid = []
  for (const [, ra, body] of xml.matchAll(ROW)) {
    if (!body || !/<v>|<is>|<f\b/.test(body)) continue
    const r = Number(refOf(ra!)![2])
    for (const [, a, inner] of body.matchAll(CELL)) {
      const t = cellText(a!, inner ?? '', strings)
      if (t) (out[r - 1] ??= [])[colNo(refOf(a!)![1]!) - 1] = t
    }
  }
  return trimGrid(Array.from(out, (r) => Array.from(r ?? [], (c) => c ?? '')))
}

export const sameGrid = (a: Grid, b: Grid) => JSON.stringify(trimGrid(a)) === JSON.stringify(trimGrid(b))

/** No requests in the sheet: nothing right of column A (the labels may be there). */
export const isFree = (g: Grid) => trimGrid(g).every((r) => r.length <= 1)

/** The sheet with exactly these values: cells keep their format, other values are emptied. */
export function writeGrid(xml: string, grid: Grid): string {
  const open = /<sheetData\s*\/>|<sheetData>/.exec(xml)
  if (!open) throw new Error('sheetData not found')
  const start = open.index
  const empty = open[0] !== '<sheetData>'
  const end = empty ? start + open[0].length : xml.indexOf('</sheetData>', start) + '</sheetData>'.length
  const data = empty ? '' : xml.slice(start + '<sheetData>'.length, end - '</sheetData>'.length)
  const colStyle = [...xml.slice(0, start).matchAll(/<col\b[^>]*>/g)].map((m) => ({
    min: Number(/\bmin="(\d+)"/.exec(m[0])?.[1]),
    max: Number(/\bmax="(\d+)"/.exec(m[0])?.[1]),
    s: /\bstyle="(\d+)"/.exec(m[0])?.[1],
  }))
  const styleFor = (c: number) => colStyle.find((x) => c >= x.min && c <= x.max)?.s

  const rowXml = (r: number, attrs: string, body: string) => {
    const want = grid[r - 1] ?? []
    const cells = new Map<number, string>()
    for (const [, a, inner] of body.matchAll(CELL)) {
      const s = /\bs="(\d+)"/.exec(a!)?.[1]
      const ref = refOf(a!)!
      void inner
      cells.set(colNo(ref[1]!), `<c r="${ref[1]}${r}"${s ? ` s="${s}"` : ''}/>`)
    }
    want.forEach((v, i) => {
      if (!v) return
      const c = i + 1
      const s = /\bs="(\d+)"/.exec(cells.get(c) ?? '')?.[1] ?? (cells.has(c) ? undefined : styleFor(c))
      cells.set(c, `<c r="${colName(c)}${r}"${s ? ` s="${s}"` : ''} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`)
    })
    const sorted = [...cells].sort((x, y) => x[0] - y[0]).map((x) => x[1]).join('')
    return `<row${attrs.replace(/\s+spans="[^"]*"/, '').replace(/\s+$/, '')}>${sorted}</row>`
  }

  let out = ''
  let next = 1 // the next wanted row not written yet
  const fill = (before: number) => {
    for (; next < before && next <= grid.length; next++) if ((grid[next - 1] ?? []).some(Boolean)) out += rowXml(next, ` r="${next}"`, '')
  }
  for (const m of data.matchAll(ROW)) {
    const r = Number(refOf(m[1]!)![2])
    fill(r)
    const has = /<v>|<is>|<f\b/.test(m[2] ?? '')
    out += r <= grid.length || has ? rowXml(r, m[1]!, m[2] ?? '') : m[0]
    next = Math.max(next, r + 1)
  }
  fill(grid.length + 1)
  const head = xml.slice(0, start).replace(/(<dimension ref=")([^"]*)(")/, (all, a: string, ref: string, z: string) => {
    const e = /(?:.*:)?([A-Z]+)(\d+)$/.exec(ref)
    if (!e) return all
    const c = Math.max(colNo(e[1]!), ...grid.map((r) => r.length))
    return `${a}A1:${colName(c)}${Math.max(Number(e[2]), grid.length)}${z}`
  })
  return `${head}<sheetData>${out}</sheetData>${xml.slice(end)}`
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]!) & 255]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** The zip with some parts replaced; all others are copied as they are (still compressed). */
export function replaceParts(zip: Uint8Array, parts: Record<string, Uint8Array>, deflate: (b: Uint8Array) => Uint8Array): Uint8Array {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  let e = zip.length - 22
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--
  if (e < 0) throw new Error('not a zip file')
  const count = dv.getUint16(e + 10, true)
  const cdAt = dv.getUint32(e + 16, true)
  if (count === 0xffff || cdAt === 0xffffffff) throw new Error('zip64 is not supported')
  const dec = new TextDecoder()
  const list: { name: string; cd: Uint8Array; at: number }[] = []
  for (let i = 0, p = cdAt; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad zip directory')
    const n = dv.getUint16(p + 28, true)
    const len = 46 + n + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true)
    list.push({ name: dec.decode(zip.subarray(p + 46, p + 46 + n)), cd: zip.slice(p, p + len), at: dv.getUint32(p + 42, true) })
    p += len
  }
  for (const name of Object.keys(parts)) if (!list.some((x) => x.name === name)) throw new Error(`part not found: ${name}`)
  const starts = [...list.map((x) => x.at), cdAt].sort((a, b) => a - b)
  const chunks: Uint8Array[] = []
  let pos = 0
  const add = (b: Uint8Array) => {
    chunks.push(b)
    pos += b.length
  }
  for (const x of [...list].sort((a, b) => a.at - b.at)) {
    const cd = new DataView(x.cd.buffer, x.cd.byteOffset)
    const at = pos
    const body = parts[x.name]
    if (body) {
      const packed = deflate(body)
      const crc = crc32(body)
      const nameBytes = x.cd.subarray(46, 46 + cd.getUint16(28, true))
      const flags = cd.getUint16(8, true) & ~8 // sizes are in the header, no data descriptor
      const h = new Uint8Array(30 + nameBytes.length)
      const hv = new DataView(h.buffer)
      hv.setUint32(0, 0x04034b50, true)
      hv.setUint16(4, 20, true)
      hv.setUint16(6, flags, true)
      hv.setUint16(8, 8, true)
      hv.setUint32(10, cd.getUint32(12, true), true)
      hv.setUint32(14, crc, true)
      hv.setUint32(18, packed.length, true)
      hv.setUint32(22, body.length, true)
      hv.setUint16(26, nameBytes.length, true)
      h.set(nameBytes, 30)
      add(h)
      add(packed)
      cd.setUint16(8, flags, true)
      cd.setUint16(10, 8, true)
      cd.setUint32(16, crc, true)
      cd.setUint32(20, packed.length, true)
      cd.setUint32(24, body.length, true)
    } else {
      add(zip.subarray(x.at, starts[starts.indexOf(x.at) + 1]))
    }
    cd.setUint32(42, at, true)
  }
  const cdStart = pos
  for (const x of list) add(x.cd)
  const eocd = zip.slice(e)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(12, pos - cdStart, true)
  ev.setUint32(16, cdStart, true)
  add(eocd)
  const out = new Uint8Array(pos)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}
