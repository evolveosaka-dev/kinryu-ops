// A folder share link of SharePoint / OneDrive: open it, read files in it, and save a file under a lock. No imports.

export interface Folder {
  origin: string
  /** /personal/<user> or /sites/<name> */
  site: string
  /** server-relative path of the shared folder */
  path: string
  cookie: string
}

/** A folder share link → its server-relative path and the cookies (FedAuth) that let the REST API read inside it. */
export async function openFolder(shareUrl: string): Promise<Folder> {
  let url = shareUrl
  const cookies = new Map<string, string>()
  const header = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  for (let hop = 0; hop < 8; hop++) {
    const res = await fetch(url, { redirect: 'manual', headers: cookies.size ? { Cookie: header() } : {} })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair!.indexOf('=')
      if (i > 0) cookies.set(pair!.slice(0, i).trim(), pair!.slice(i + 1).trim())
    }
    const next = res.headers.get('location')
    await res.body?.cancel()
    if (res.status >= 300 && res.status < 400 && next) {
      url = new URL(next, url).toString()
      continue
    }
    if (!res.ok) throw new Error(`folder link failed: HTTP ${res.status}`)
    const u = new URL(url)
    const path = u.searchParams.get('id')
    if (!path) throw new Error('folder link: no folder found (link expired or not shared?)')
    return { origin: u.origin, site: path.split('/').slice(0, 3).join('/'), path, cookie: header() }
  }
  throw new Error('folder link: too many redirects')
}

export const enc = (path: string) => path.split('/').map((p) => encodeURIComponent(p).replace(/'/g, "''")).join('/')
const JSON_TYPE = 'application/json;odata=nometadata'
export const rest = (f: Folder, call: string) => fetch(`${f.origin}${f.site}/_api/web/${call}`, { headers: { Cookie: f.cookie, Accept: JSON_TYPE } })

export async function downloadFromFolder(f: Folder, path: string): Promise<Uint8Array> {
  const res = await rest(f, `GetFileByServerRelativeUrl('${enc(path)}')/$value`)
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('download is not an Excel file')
  return bytes
}

/** Someone has the file open or checked out: try again later. */
export class FileBusy extends Error {}

/**
 * Changes a file while nobody else can: check out → read → save → check → check in. (A save with an old ETag is NOT
 * refused by SharePoint for a share link, measured 2026-12-22, so the lock is what protects other people's edits.)
 * `edit` gets the bytes read under the lock and returns the new file, or null to leave it. `verify` gets the saved file;
 * when it says no, or anything fails, the check-out is undone and the file stays as it was.
 */
export async function editLocked(
  f: Folder,
  path: string,
  edit: (bytes: Uint8Array) => Uint8Array | null,
  verify: (bytes: Uint8Array) => boolean,
): Promise<boolean> {
  const web = `${f.origin}${f.site}/_api`
  const ctx = await fetch(`${web}/contextinfo`, { method: 'POST', headers: { Cookie: f.cookie, Accept: JSON_TYPE } })
  if (!ctx.ok) throw new Error(`save: no permission (HTTP ${ctx.status})`)
  const digest = ((await ctx.json()) as { FormDigestValue: string }).FormDigestValue
  const file = `${web}/web/GetFileByServerRelativeUrl('${enc(path)}')`
  const post = (url: string, headers: Record<string, string> = {}, body?: Uint8Array) =>
    fetch(url, { method: 'POST', headers: { Cookie: f.cookie, Accept: JSON_TYPE, 'X-RequestDigest': digest, ...headers }, body: body as BodyInit | undefined })
  const lock = await post(`${file}/CheckOut()`)
  const lockText = await lock.text()
  if (!lock.ok) {
    if (lock.status === 423 || /lock|checked out|ロック|チェックアウト/i.test(lockText)) throw new FileBusy('the file is open or checked out')
    throw new Error(`check out failed: HTTP ${lock.status}`)
  }
  let done = false
  try {
    const next = edit(await downloadFromFolder(f, path))
    if (!next) return false
    const put = await post(`${file}/$value`, { 'X-HTTP-Method': 'PUT', 'Content-Type': 'application/octet-stream' }, next)
    await put.body?.cancel()
    if (!put.ok) throw new Error(`save failed: HTTP ${put.status}`)
    if (!verify(await downloadFromFolder(f, path))) throw new Error('the saved file could not be verified; not changed')
    const back = await post(`${file}/CheckIn(comment='kinryu-ops',checkintype=1)`)
    await back.body?.cancel()
    if (!back.ok) throw new Error(`check in failed: HTTP ${back.status}`)
    done = true
    return true
  } finally {
    if (!done) {
      const undo = await post(`${file}/UndoCheckOut()`).catch(() => null)
      await undo?.body?.cancel()
      if (!undo?.ok) console.error('undo check out failed', undo?.status)
    }
  }
}

/** Undo a check-out left by a run that was cut off (nothing happens when the file is not checked out by this link). */
export async function releaseLock(f: Folder, path: string): Promise<void> {
  const web = `${f.origin}${f.site}/_api`
  const headers = { Cookie: f.cookie, Accept: JSON_TYPE }
  const ctx = await fetch(`${web}/contextinfo`, { method: 'POST', headers })
  if (!ctx.ok) return
  const digest = ((await ctx.json()) as { FormDigestValue: string }).FormDigestValue
  const res = await fetch(`${web}/web/GetFileByServerRelativeUrl('${enc(path)}')/UndoCheckOut()`, { method: 'POST', headers: { ...headers, 'X-RequestDigest': digest } })
  await res.body?.cancel()
}
