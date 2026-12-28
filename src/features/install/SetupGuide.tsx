import { useQuery } from '@tanstack/react-query'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useMe } from '../../app/auth'
import { Sheet } from '../../components/Sheet'
import { Button, ErrorBox } from '../../components/ui'
import { tokyoParts } from '../../domain/time'
import { cx } from '../../lib/cx'
import { errorMessage } from '../../lib/format'
import { canPromptInstall, isInAppBrowser, isStandalone, onInstallChange, promptInstall, wasInstalled } from '../../lib/install'
import { enablePush, PushNotReadyError, testPush } from '../../lib/push'
import { unwrap } from '../../lib/queries'
import { supabase } from '../../lib/supabase'
import { detectPhone } from '../attachments/VideoSizeGuide'
import { PushHomeCard } from '../profile/PushSettings'
import { usePushState } from '../profile/usePushState'
import { InstallCard, InstallStepList } from './InstallCard'

const LATER_KEY = 'setupGuideLater'
const today = () => tokyoParts(new Date()).date

function readLater(): boolean {
  try {
    return localStorage.getItem(LATER_KEY) === today()
  } catch {
    return false
  }
}

function Part({ n, title, done, children }: { n: number; title: string; done?: string | false; children?: ReactNode }) {
  return (
    <section className={cx('flex flex-col gap-2 rounded-2xl border-2 p-3', done ? 'border-green-300 bg-green-50' : 'border-violet-300 bg-violet-50')}>
      <h3 className="flex items-center gap-2 text-[17px] font-bold">
        <span className={cx('flex size-8 shrink-0 items-center justify-center rounded-full text-white', done ? 'bg-green-700' : 'bg-violet-700')}>{done ? '✓' : n}</span>
        {title}
        {done && <span className="text-sm text-green-800">{done}</span>}
      </h3>
      {children}
    </section>
  )
}

/**
 * ホーム top (owner, 2026-12-28): one guide for ホーム画面に追加 + 通知. Opens by itself once a day until the person has
 * notifications on (any phone of theirs); 「あとで」 = tomorrow again. Others keep the small install card only.
 */
export function SetupGuide() {
  const { t } = useTranslation()
  const me = useMe()
  const phone = detectPhone()
  const { support, state, refresh } = usePushState()
  const canPrompt = useSyncExternalStore(onInstallChange, canPromptInstall)
  const installed = useSyncExternalStore(onInstallChange, wasInstalled) || isStandalone()
  const [later, setLater] = useState(readLater)
  const [turnedOn, setTurnedOn] = useState(false)
  const [video, setVideo] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const phones = useQuery({
    queryKey: ['my_push_phones', me.id],
    queryFn: async () => unwrap<{ user_id: string }[]>(await supabase.from('push_subscriptions').select('user_id').eq('user_id', me.id).limit(1)),
  })

  if (!phone) return <PushHomeCard />
  const inApp = isInAppBrowser()
  if (!turnedOn) {
    if (!phones.data || state === 'loading') return null
    if (phones.data.length > 0 || state === 'on' || (support === 'unsupported' && !inApp)) return <InstallCard />
    if (later) return null
  }

  const close = () => {
    try {
      localStorage.setItem(LATER_KEY, today())
    } catch {
      // private mode: asked again at the next start
    }
    setLater(true)
    setTurnedOn(false)
  }
  const turnOn = async () => {
    setBusy(true)
    setError(null)
    try {
      if (await enablePush()) {
        setTurnedOn(true)
        await testPush()
      }
    } catch (e) {
      setError(e instanceof PushNotReadyError ? `${t('push.notReady')} (${e.detail})` : errorMessage(e))
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  return (
    <Sheet title={`🔔 ${t('setup.title')}`} onClose={close}>
      <p>{t('setup.intro')}</p>
      {!turnedOn &&
        (video ? (
          // public/guide/*.mp4: not in the service worker's precache, loaded only on this tap
          <video src={`${import.meta.env.BASE_URL}guide/${phone}.mp4`} controls autoPlay muted playsInline className="mx-auto aspect-[9/16] max-h-[70vh] rounded-2xl border border-line" />
        ) : (
          <Button variant="secondary" onClick={() => setVideo(true)}>
            ▶ {t('setup.video')}
          </Button>
        ))}
      <Part n={1} title={t('setup.step1')} done={installed && t('setup.step1Done')}>
        {!installed &&
          (canPrompt ? (
            <Button onClick={() => void promptInstall()}>📲 {t('install.button')}</Button>
          ) : (
            <InstallStepList />
          ))}
      </Part>
      <Part n={2} title={t('setup.step2')} done={turnedOn && t('push.turnedOn')}>
        {turnedOn ? (
          <>
            <p className="font-bold">{t('setup.testAsk')}</p>
            <Button onClick={close}>✅ {t('setup.got')}</Button>
            <Link to="/profile" className="flex min-h-11 items-center justify-center font-bold text-brand underline">
              {t('setup.notGot')}
            </Link>
          </>
        ) : support !== 'ok' ? (
          <p>{t('setup.step2Locked')}</p>
        ) : state === 'denied' ? (
          <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">⚠️ {t('push.denied')}</p>
        ) : (
          <Button disabled={busy} onClick={() => void turnOn()} className="min-h-14 text-lg">
            🔔 {t('push.turnOn')}
          </Button>
        )}
        {error && <ErrorBox message={error} />}
      </Part>
      {!turnedOn && (
        <Button variant="secondary" onClick={close}>
          {t('setup.later')}
        </Button>
      )}
    </Sheet>
  )
}
