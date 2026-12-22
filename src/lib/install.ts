// 「ホーム画面に追加する」 (owner, 2026-12-22): Android Chrome fires `beforeinstallprompt` once per page load;
// keep it so a button can open the install dialog later. iPhone has no such event (steps only).

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallPromptEvent | null = null
let installed = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((f) => f())

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as InstallPromptEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    installed = true
    deferred = null
    emit()
  })
}

export const canPromptInstall = () => deferred !== null
export const wasInstalled = () => installed

export function onInstallChange(f: () => void) {
  listeners.add(f)
  return () => void listeners.delete(f)
}

/** Opens the browser's install dialog; true = the user accepted. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred
  if (!e) return false
  deferred = null
  await e.prompt()
  const { outcome } = await e.userChoice
  if (outcome === 'accepted') installed = true
  emit()
  return outcome === 'accepted'
}

/** Opened from the home-screen icon (or installed app window). */
export const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

/** LINE / Facebook / Instagram in-app browsers cannot add to the home screen. */
export const isInAppBrowser = (ua = navigator.userAgent) => /\bLine\/|FBAN|FBAV|Instagram|KAKAOTALK/i.test(ua)

const KEY = 'installCardHiddenUntil'
export const installCardHidden = () => Number(localStorage.getItem(KEY) ?? 0) > Date.now()
export const hideInstallCard = (days = 7) => localStorage.setItem(KEY, String(Date.now() + days * 864e5))
