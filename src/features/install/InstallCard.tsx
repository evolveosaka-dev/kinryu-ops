import { useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Sheet } from '../../components/Sheet'
import { canPromptInstall, hideInstallCard, installCardHidden, isInAppBrowser, isStandalone, onInstallChange, promptInstall, wasInstalled } from '../../lib/install'
import { cx } from '../../lib/cx'
import { detectPhone, iosRow } from '../attachments/VideoSizeGuide'

/** iPhone share button □↑ (drawn, so it looks like the one on the screen). */
function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" className="inline size-6 align-[-5px] text-blue-600" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3v12M8 7l4-4 4 4" />
      <path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
    </svg>
  )
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 rounded-xl border border-line bg-white p-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-lg font-bold text-white">{n}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-[16px]">{children}</div>
    </li>
  )
}

/** Steps for this phone only (iPhone: the share menu of this iOS version; in LINE etc.: open in Safari first). */
export function InstallStepList() {
  const { t } = useTranslation()
  const phone = detectPhone() ?? 'iphone'
  const inApp = isInAppBrowser()
  const row = iosRow()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(location.href.split('#')[0]!)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <>
      {inApp ? (
        <>
          <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950 ring-1 ring-amber-300">⚠️ {t('install.inApp', { browser: phone === 'iphone' ? 'Safari' : 'Chrome' })}</p>
          <ol className="flex flex-col gap-2">
            <Step n={1}>{t('install.inAppMenu', { browser: phone === 'iphone' ? 'Safari' : 'Chrome' })}</Step>
            <Step n={2}>
              {t('install.inAppCopy')}
              <button type="button" onClick={copy} className="min-h-11 rounded-lg border-[1.5px] border-brand bg-white font-bold text-brand-dark">
                {copied ? `✓ ${t('install.copied')}` : `🔗 ${t('install.copyLink')}`}
              </button>
            </Step>
            <Step n={3}>{t('install.inAppThen')}</Step>
          </ol>
        </>
      ) : phone === 'iphone' ? (
        <ol className="flex flex-col gap-2">
          <Step n={1}>
            <span className="font-bold">
              {t('install.iosShare')} <ShareIcon />
            </span>
            {row ? (
              <span className="rounded-lg bg-amber-50 px-2 py-1 ring-1 ring-amber-300">{t(`installGuide.iphone.s2v.${row}`)}</span>
            ) : (
              (['ios27', 'ios26', 'older'] as const).map((v) => (
                <span key={v} className="rounded-lg bg-slate-50 px-2 py-1 text-sm">
                  {t(`installGuide.iphone.s2v.${v}`)}
                </span>
              ))
            )}
          </Step>
          <Step n={2}>
            <span className="font-bold">{t('install.iosAdd')}</span>
            <span className="text-sm text-slate-700">{t('installGuide.iphone.s3')}</span>
          </Step>
          <Step n={3}>
            <span className="font-bold">{t('install.iosDone')}</span>
            <span className="text-sm text-slate-700">{t('installGuide.iphone.s4')}</span>
          </Step>
        </ol>
      ) : (
        <ol className="flex flex-col gap-2">
          <Step n={1}>{t('installGuide.android.s2')}</Step>
          <Step n={2}>{t('installGuide.android.s3')}</Step>
          <Step n={3}>{t('installGuide.android.s4')}</Step>
        </ol>
      )}
      <p className="text-sm text-slate-700">{t('installGuide.note')}</p>
    </>
  )
}

function InstallSteps({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <Sheet title={`📲 ${t('install.title')}`} onClose={onClose}>
      <InstallStepList />
    </Sheet>
  )
}

/** ホーム top: one tap to add the app to the home screen (Android: the browser dialog; iPhone: 3 steps). Hidden once installed. */
export function InstallCard() {
  const { t } = useTranslation()
  const canPrompt = useSyncExternalStore(onInstallChange, canPromptInstall)
  const done = useSyncExternalStore(onInstallChange, wasInstalled)
  const [hidden, setHidden] = useState(() => installCardHidden())
  const [steps, setSteps] = useState(false)
  const [busy, setBusy] = useState(false)
  const phone = detectPhone()
  if (hidden || done || isStandalone() || !phone) return null

  const add = async () => {
    if (!canPrompt) return setSteps(true)
    setBusy(true)
    try {
      if (await promptInstall()) setHidden(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-2xl border-2 border-brand bg-brand-soft p-3">
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand text-xl font-bold text-white">
          金
        </span>
        <p className="flex-1">
          <span className="block font-bold text-brand-dark">{t('install.cardTitle')}</span>
          <span className="block text-sm text-slate-700">{t('install.cardSub')}</span>
        </p>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={add}
          disabled={busy}
          className={cx('min-h-12 flex-1 rounded-xl bg-brand text-[17px] font-bold text-white hover:bg-brand-dark', busy && 'opacity-60')}
        >
          📲 {t('install.button')}
        </button>
        <button
          type="button"
          onClick={() => {
            hideInstallCard()
            setHidden(true)
          }}
          className="min-h-12 rounded-xl px-3 text-sm font-bold text-slate-600"
        >
          {t('install.later')}
        </button>
      </div>
      {steps && <InstallSteps onClose={() => setSteps(false)} />}
    </div>
  )
}
