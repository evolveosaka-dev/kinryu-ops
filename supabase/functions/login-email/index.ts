// A 管理者 moves an account to a new login e-mail when the person lost the old mail / Google account.
//
// POST { userId, email } → { email }
//   error = forbidden | not_found | admin_only | bad_email | same_email | email_taken (rules: login_email_change_error)
//
// The old password is replaced by a random one nobody sees: the person sets a new one with
// 「パスワードを忘れた」, which also proves that the new mailbox is theirs.
import { adminClient, HttpError, requireUser, serve } from '../_shared/http.ts'

const STATUS: Record<string, number> = { forbidden: 403, admin_only: 403, not_found: 404, bad_email: 400, same_email: 409, email_taken: 409 }

serve(async (req) => {
  const admin = adminClient()
  const caller = await requireUser(req, admin)
  if (!caller.isManager) throw new HttpError(403, 'forbidden')

  const body = (await req.json().catch(() => ({}))) as { userId?: unknown; email?: unknown }
  if (typeof body.userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.userId)) throw new HttpError(404, 'not_found')
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const args = { p_actor: caller.id, p_user: body.userId, p_email: email }

  const check = await admin.rpc('login_email_change_error', args)
  if (check.error) throw new HttpError(500, check.error.message)
  if (check.data) throw new HttpError(STATUS[check.data as string] ?? 400, check.data as string)

  // 72 bytes = the longest password bcrypt reads
  const password = crypto.randomUUID() + crypto.randomUUID()
  const changed = await admin.auth.admin.updateUserById(body.userId, { email, email_confirm: true, password })
  if (changed.error) {
    if (changed.error.code === 'email_exists') throw new HttpError(409, 'email_taken')
    throw new HttpError(500, changed.error.message)
  }

  // Safe to run again with the same address if this step fails: the profile still has the old one.
  const done = await admin.rpc('finish_login_email_change', args)
  if (done.error) throw new HttpError(500, done.error.message)
  return { email }
})
