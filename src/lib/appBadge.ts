// Number on the app icon (owner, 2026-12-30): iPhone 16.4+ after ホーム画面に追加 (also Chrome / Edge on a computer).
// App closed: public/push-sw.js adds 1 per notification. App open: the number becomes what is still unread inside
// the app (useAppBadge; for 管理者 + what waits for their approval), so it goes down as things are read or decided. Android has no such API: the phone itself shows a dot
// or a number for the notifications not opened yet. The place of the number on the icon is fixed by the phone.
import { createStore, set } from 'idb-keyval'
import { useEffect } from 'react'

// same database, store and key as public/push-sw.js
let idbStore: ReturnType<typeof createStore> | null = null
const store = () => (idbStore ??= createStore('kinryu-badge', 'kv'))

/** Never throws: a missing number must not disturb the app. */
export async function setBadge(n: number) {
  if (!('setAppBadge' in navigator)) return
  try {
    await set('n', n, store())
    await (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge())
  } catch {
    // no permission yet, or storage blocked
  }
}

/** While the app is on the screen: icon number = unread things in the app (undefined = not loaded yet). */
export function useAppBadge(unread: number | undefined) {
  useEffect(() => {
    if (unread === undefined) return
    const apply = () => {
      if (document.visibilityState === 'visible') void setBadge(unread)
    }
    apply()
    document.addEventListener('visibilitychange', apply)
    return () => document.removeEventListener('visibilitychange', apply)
  }, [unread])
}
