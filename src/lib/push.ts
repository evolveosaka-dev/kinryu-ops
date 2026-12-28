import { supabase } from './supabase'

/** VAPID application server key (public; the private half is the Edge Function secret VAPID_KEYS). */
export const VAPID_PUBLIC_KEY = 'BCzT051rPIR5oVwXx94aUc4_rOWDhRuAmK7dHuNhdP52lmYIbXargEd53UEbAmuE8flx5IeHioSGAKytfrxmv1k'

export type PushSupport = 'ok' | 'install' | 'unsupported'

const isIos = (ua: string, touch: number) => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1)

/** 'install' = iPhone in Safari: web push works only after ホーム画面に追加 (iOS 16.4+), opened from the icon. */
export function pushSupport(): PushSupport {
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
  if (isIos(navigator.userAgent, navigator.maxTouchPoints) && !standalone) return 'install'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported'
  return 'ok'
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64url.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(s.length))
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** The worker did not start (iPhone right after ホーム画面に追加); `detail` is for us, the person sees push.notReady. */
export class PushNotReadyError extends Error {
  constructor(readonly detail: string) {
    super(`service worker not ready (${detail})`)
  }
}

/** Resolves once this registration has a running worker. */
function whenActive(reg: ServiceWorkerRegistration, ms: number): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const look = () => {
      if (reg.active) resolve(reg)
      else if (Date.now() - started >= ms) reject(new PushNotReadyError(reg.installing ? 'installing' : reg.waiting ? 'waiting' : 'none'))
      else setTimeout(look, 200)
    }
    look()
  })
}

/**
 * The app's own worker first has to store the whole app (80+ files) and can hang on an iPhone right after
 * ホーム画面に追加 (owner, 2026-12-28). Push does not need those files: after a short wait, a small worker with
 * only push-sw.js takes over, under its own scope so that it never touches the pages.
 */
async function registration(): Promise<ServiceWorkerRegistration> {
  const base = import.meta.env.BASE_URL
  const main = await navigator.serviceWorker.getRegistration(base)
  if (main?.active) return main
  if (main) {
    try {
      return await whenActive(main, 4000)
    } catch {
      // the small worker below
    }
  }
  try {
    return await whenActive(await navigator.serviceWorker.register(`${base}push-sw.js`, { scope: `${base}push/` }), 10000)
  } catch (e) {
    throw e instanceof PushNotReadyError ? e : new PushNotReadyError(e instanceof Error ? `${e.name}: ${e.message}` : String(e))
  }
}

/** This phone's subscription, whichever worker holds it. Never waits for a worker, so the button shows at once. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') return null
  for (const reg of await navigator.serviceWorker.getRegistrations()) {
    const sub = await reg.pushManager.getSubscription()
    if (sub) return sub
  }
  return null
}

async function save(sub: PushSubscription) {
  const j = sub.toJSON()
  const { error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: sub.endpoint,
    p_p256dh: j.keys?.p256dh ?? '',
    p_auth: j.keys?.auth ?? '',
    p_user_agent: navigator.userAgent,
  })
  if (error) throw error
}

/** Ask permission (must run from a tap), subscribe this phone and save it. Returns false when the person said no. */
export async function enablePush(): Promise<boolean> {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return false
  const sub =
    (await currentSubscription()) ?? (await (await registration()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) }))
  await save(sub)
  return true
}

export async function disablePush() {
  const sub = await currentSubscription()
  if (!sub) return
  await supabase.rpc('delete_push_subscription', { p_endpoint: sub.endpoint })
  await sub.unsubscribe()
}

/** At app start: keep this phone's subscription saved under the signed-in person (it can change or move). */
export async function syncPush() {
  if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return
  const sub = await currentSubscription()
  if (sub) await save(sub)
}

/** テスト通知 to my phones, sent at once (not waiting for the 1-minute cron). */
export async function testPush() {
  const { error } = await supabase.rpc('send_test_push')
  if (error) throw error
  await supabase.functions.invoke('send-push', { body: { action: 'send' } })
}
