import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ErrorBox, TextInput } from '../../components/ui'
import { appBaseUrl, supabase } from '../../lib/supabase'
import { cleanCode, clearPendingReset, savePendingReset } from './resetCode'

const RESEND_SECONDS = 60

/** Second step of 「パスワードを忘れた」. A correct code signs in and App shows UpdatePasswordPage. */
export function ResetCodeForm({ email, justSent, onBack }: { email: string; justSent: boolean; onBack: () => void }) {
  const { t } = useTranslation()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [wait, setWait] = useState(justSent ? RESEND_SECONDS : 0)

  useEffect(() => {
    if (wait <= 0) return
    const id = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(id)
  }, [wait])

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    setBusy(true)
    setError(null)
    const { error: e } = await supabase.auth.verifyOtp({ email, token: code, type: 'recovery' })
    setBusy(false)
    if (e) return setError(e.code === 'otp_expired' || e.status === 403 ? t('auth.codeBad') : e.message)
    clearPendingReset()
  }

  const resend = async () => {
    setError(null)
    setBusy(true)
    const { error: e } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: appBaseUrl() })
    setBusy(false)
    if (e) return setError(e.status === 429 ? t('auth.tooMany') : e.message)
    savePendingReset(email)
    setCode('')
    setWait(RESEND_SECONDS)
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p className="rounded-xl bg-green-50 p-3 text-sm font-bold text-green-800">{t('auth.codeSent', { email })}</p>
      <TextInput
        label={t('auth.code')}
        hint={t('auth.codeHint')}
        value={code}
        onChange={(e) => setCode(cleanCode(e.target.value))}
        inputMode="numeric"
        autoComplete="one-time-code"
        className="text-center text-2xl font-bold tracking-[0.3em]"
        required
      />
      {error && <ErrorBox message={error} />}
      <Button type="submit" disabled={busy || code.length < 6}>
        {t('auth.codeNext')}
      </Button>
      <div className="flex flex-col items-start gap-1">
        <Button variant="ghost" disabled={busy || wait > 0} onClick={() => void resend()}>
          {wait > 0 ? t('auth.resendWait', { s: wait }) : t('auth.resend')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            clearPendingReset()
            onBack()
          }}
        >
          {t('auth.otherEmail')}
        </Button>
      </div>
    </form>
  )
}
