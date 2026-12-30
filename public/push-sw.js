// Web push, loaded into the generated service worker (vite.config.ts workbox.importScripts), or running alone
// under the scope push/ when that worker is not ready (src/lib/push.ts). So: app root = folder of this script.
// The payload comes from the Edge Function send-push: { title, body, url, tag }; url is an app route (HashRouter).
const APP_ROOT = new URL('./', self.location.href).href

// Number on the app icon (iPhone 16.4+, computers; Android shows its own dot / number): + 1 for each notification
// while the app is not on the screen. Opening the app sets it to what is unread there (src/lib/appBadge.ts, which
// uses the same database, store and key).
async function addToBadge() {
  if (!self.navigator.setAppBadge) return
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  if (pages.some((c) => c.url.startsWith(APP_ROOT) && c.visibilityState === 'visible')) return
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('kinryu-badge')
    open.onupgradeneeded = () => open.result.createObjectStore('kv')
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  try {
    const n = await new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite')
      const kv = tx.objectStore('kv')
      let next = 1
      const old = kv.get('n')
      old.onsuccess = () => {
        next = (Number(old.result) || 0) + 1
        kv.put(next, 'n')
      }
      tx.oncomplete = () => resolve(next)
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
    await self.navigator.setAppBadge(n)
  } finally {
    db.close()
  }
}

self.addEventListener('push', (event) => {
  let d = {}
  try {
    d = event.data ? event.data.json() : {}
  } catch {
    d = { body: event.data ? event.data.text() : '' }
  }
  // the notification must appear even when the number cannot be written
  event.waitUntil(addToBadge().catch(() => undefined))
  event.waitUntil(
    self.registration.showNotification(d.title || '金龍ラーメン専用アプリ', {
      body: d.body || '',
      tag: d.tag,
      data: { url: d.url || '/' },
      lang: 'ja',
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const route = (event.notification.data && event.notification.data.url) || '/'
  const target = new URL(`#${route}`, APP_ROOT).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => c.url.startsWith(APP_ROOT))
      if (open) return open.focus().then(() => open.navigate(target)).catch(() => self.clients.openWindow(target))
      return self.clients.openWindow(target)
    }),
  )
})
