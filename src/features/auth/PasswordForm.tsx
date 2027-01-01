import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Checkbox, ErrorBox, TextInput } from '../../components/ui'
import { supabase } from '../../lib/supabase'

/** New password for the signed-in user (after a reset code, or from 設定). */
export function PasswordForm({ submitLabel, onDone }: { submitLabel: string; onDone: () => void }) {
  const { t } = useTranslation()
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    setBusy(true)
    setError(null)
    const { error: e } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (e) return setError(e.code === 'same_password' ? t('auth.samePassword') : e.code === 'weak_password' ? t('auth.weakPassword') : e.message)
    setPassword('')
    onDone()
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <TextInput
        label={t('auth.newPassword')}
        hint={t('auth.passwordHint')}
        type={show ? 'text' : 'password'}
        minLength={8}
        maxLength={72}
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="new-password"
      />
      <Checkbox checked={show} onChange={setShow}>
        {t('auth.showPassword')}
      </Checkbox>
      {error && <ErrorBox message={error} />}
      <Button type="submit" disabled={busy}>
        {submitLabel}
      </Button>
    </form>
  )
}
