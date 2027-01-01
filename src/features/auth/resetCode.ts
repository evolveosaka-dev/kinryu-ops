// The reset code is typed in the app itself: a link would open in Safari, which does not share
// the login with the icon on the home screen (and PKCE links only work where they were asked for).
const KEY = 'kinryu.resetEmail'
const VALID_MS = 60 * 60 * 1000

/** Remembered because the phone may restart the app while the person reads the mail. */
export function savePendingReset(email: string, now = Date.now()) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ email, at: now }))
  } catch {
    /* private mode: the code can still be typed while the app stays open */
  }
}

export function loadPendingReset(now = Date.now()): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { email?: unknown; at?: unknown } | null
    return v && typeof v.email === 'string' && typeof v.at === 'number' && now - v.at < VALID_MS ? v.email : null
  } catch {
    return null
  }
}

export function clearPendingReset() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* nothing stored */
  }
}

/** Full-width digits (Japanese keyboard) and spaces from copy & paste → plain digits. */
export const cleanCode = (v: string) => v.normalize('NFKC').replace(/\D/g, '').slice(0, 10)
