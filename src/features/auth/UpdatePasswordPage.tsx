import { useTranslation } from 'react-i18next'
import { useAuth } from '../../app/auth'
import { useToast } from '../../components/Toast'
import { Card } from '../../components/ui'
import { PasswordForm } from './PasswordForm'

export function UpdatePasswordPage() {
  const { t } = useTranslation()
  const { clearRecovery } = useAuth()
  const toast = useToast()

  return (
    <main className="mx-auto max-w-md px-4 py-6">
      <Card className="flex flex-col gap-3">
        <h1 className="text-lg font-bold">{t('auth.resetTitle')}</h1>
        <PasswordForm
          submitLabel={t('auth.updatePassword')}
          onDone={() => {
            toast(t('auth.passwordUpdated'))
            clearRecovery()
          }}
        />
      </Card>
    </main>
  )
}
