import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMe } from '../../app/auth'
import { useToast } from '../../components/Toast'
import { Button, Card, SectionTitle } from '../../components/ui'
import { PasswordForm } from '../auth/PasswordForm'

/** An app password besides Google, so a lost Google login does not lock the person out. */
export function PasswordCard() {
  const { t } = useTranslation()
  const me = useMe()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  // test / demo accounts are shared: nobody may change the password for the others
  if (me.is_test_account) return null

  return (
    <Card className="flex flex-col gap-3">
      <SectionTitle>🔑 {t('profile.password.title')}</SectionTitle>
      <p className="text-sm text-slate-700">{t('profile.password.note', { email: me.email })}</p>
      {open ? (
        <>
          <p className="text-xs text-slate-600">{t('profile.password.signOut')}</p>
          <PasswordForm
            submitLabel={t('action.save')}
            onDone={() => {
              setOpen(false)
              toast(t('auth.passwordUpdated'))
            }}
          />
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {t('action.cancel')}
          </Button>
        </>
      ) : (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {t('profile.password.set')}
        </Button>
      )}
    </Card>
  )
}
