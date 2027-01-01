import { FunctionsHttpError } from '@supabase/supabase-js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Checkbox, ErrorBox, TextInput } from '../../components/ui'
import { errorMessage } from '../../lib/format'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import type { Profile } from '../../lib/types'

const KNOWN = ['forbidden', 'admin_only', 'not_found', 'bad_email', 'same_email', 'email_taken'] as const
type Known = (typeof KNOWN)[number]
interface Change {
  id: number
  at: string
  actor_id: string | null
  diff: { email?: [string, string] }
}

/** 管理者 moves an account to a new login e-mail (Edge Function login-email); shifts and records stay. */
export function LoginEmailBox({ user, nameOf }: { user: Profile; nameOf: (id: string | null) => string }) {
  const { t } = useTranslation('manager')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [checked, setChecked] = useState(false)
  const history = useQuery({
    queryKey: ['login_email_history', user.id],
    enabled: open,
    queryFn: async () =>
      unwrap<Change[]>(
        await supabase.from('audit_log').select('id, at, actor_id, diff').eq('table_name', 'profiles').eq('action', 'login_email').eq('row_id', user.id).order('at', { ascending: false }),
      ),
  })
  const change = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke<{ email: string }>('login-email', { body: { userId: user.id, email: email.trim() } })
      if (error instanceof FunctionsHttpError) {
        const json = (await (error.context as Response).json().catch(() => ({}))) as { error?: string }
        const code = KNOWN.find((k): k is Known => k === json.error)
        throw new Error(code ? t(`users.loginEmail.error.${code}`) : (json.error ?? error.message))
      }
      if (error) throw error
      return data!.email
    },
    onSuccess: () => {
      setChecked(false)
      setEmail('')
      void queryClient.invalidateQueries({ queryKey: ['profiles'] })
      void queryClient.invalidateQueries({ queryKey: ['login_email_history', user.id] })
    },
  })

  if (!open) {
    return (
      <Button variant="ghost" className="self-start text-sm" onClick={() => setOpen(true)}>
        ✉️ {t('users.loginEmail.open')}
      </Button>
    )
  }
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-slate-50 p-3">
      <p className="font-bold">✉️ {t('users.loginEmail.open')}</p>
      {change.isSuccess ? (
        <div className="flex flex-col gap-1 rounded-lg bg-green-50 p-3 text-sm text-green-900">
          <p className="font-bold">✓ {t('users.loginEmail.done', { email: change.data })}</p>
          <p>{t('users.loginEmail.tell')}</p>
          <ol className="list-decimal pl-5">
            <li>{t('users.loginEmail.step1')}</li>
            <li>{t('users.loginEmail.step2')}</li>
            <li>{t('users.loginEmail.step3')}</li>
          </ol>
        </div>
      ) : (
        <>
          <p className="text-sm text-slate-700">{t('users.loginEmail.note')}</p>
          <TextInput label={t('users.loginEmail.new')} type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Checkbox checked={checked} onChange={setChecked}>
            {t('users.loginEmail.confirm')}
          </Checkbox>
          {change.error && <ErrorBox message={errorMessage(change.error)} />}
          <Button disabled={!checked || !email.includes('@') || change.isPending} onClick={() => change.mutate()}>
            {t('users.loginEmail.submit')}
          </Button>
        </>
      )}
      {(history.data?.length ?? 0) > 0 && (
        <div className="text-xs text-slate-600">
          <p className="font-bold">{t('users.loginEmail.history')}</p>
          {history.data!.map((h) => (
            <p key={h.id} className="break-all">
              {new Date(h.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' })} {nameOf(h.actor_id)}：{h.diff.email?.join(' → ')}
            </p>
          ))}
        </div>
      )}
      <Button
        variant="ghost"
        className="self-start text-sm"
        onClick={() => {
          setOpen(false)
          change.reset()
        }}
      >
        {t('common:action.close')}
      </Button>
    </div>
  )
}
