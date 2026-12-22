import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { renderSVG } from 'uqr'
import { appBaseUrl } from '../../lib/supabase'

/** ホーム, under 今のシフト (owner, 2026-12-22): show other staff how to start — QR code, LINE / WhatsApp / other apps, copy link. */
export function ShareAppCard() {
  const { t } = useTranslation()
  const url = appBaseUrl()
  const qr = useMemo(() => renderSVG(url, { border: 2, ecc: 'M' }), [url])
  const [copied, setCopied] = useState<'link' | 'text' | null>(null)
  const message = t('share.message', { url })
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  const copy = async (what: 'link' | 'text') => {
    try {
      await navigator.clipboard.writeText(what === 'link' ? url : message)
      setCopied(what)
    } catch {
      setCopied(null)
    }
  }
  const shareOther = async () => {
    try {
      await navigator.share({ title: t('share.shareTitle'), text: message })
    } catch {
      // closed by the user
    }
  }

  return (
    <details className="group rounded-2xl border-2 border-emerald-300 bg-emerald-50">
      <summary className="flex min-h-13 cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="text-2xl">
          📤
        </span>
        <span className="flex-1">
          <span className="block font-bold text-emerald-950">{t('share.title')}</span>
          <span className="block text-sm text-emerald-900">{t('share.sub')}</span>
        </span>
        <span aria-hidden className="text-sm text-emerald-900 transition group-open:rotate-180">
          ▼
        </span>
      </summary>
      <div className="flex flex-col gap-3 px-3 pb-4">
        <div className="flex flex-col items-center gap-1 rounded-xl bg-white p-3">
          <div className="size-52 [&>svg]:size-full" role="img" aria-label={t('share.qrAlt')} dangerouslySetInnerHTML={{ __html: qr }} />
          <p className="text-center text-sm font-bold text-slate-800">📷 {t('share.qrHelp')}</p>
          <p className="text-center text-xs break-all text-slate-600">{url}</p>
        </div>

        <a
          href={`https://line.me/R/msg/text/?${encodeURIComponent(message)}`}
          target="_blank"
          rel="noreferrer"
          className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[#06C755] text-[17px] font-bold text-white"
        >
          💬 {t('share.line')}
        </a>
        <div className="grid grid-cols-2 gap-2">
          <a
            href={`https://wa.me/?text=${encodeURIComponent(message)}`}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-12 items-center justify-center rounded-xl bg-[#25D366] px-2 font-bold text-white"
          >
            {t('share.whatsapp')}
          </a>
          {canShare ? (
            <button type="button" onClick={shareOther} className="min-h-12 rounded-xl border-[1.5px] border-brand bg-white px-2 font-bold text-brand-dark">
              📨 {t('share.other')}
            </button>
          ) : (
            <button type="button" onClick={() => copy('text')} className="min-h-12 rounded-xl border-[1.5px] border-brand bg-white px-2 font-bold text-brand-dark">
              {copied === 'text' ? `✓ ${t('share.copied')}` : `📋 ${t('share.copyText')}`}
            </button>
          )}
        </div>
        <button type="button" onClick={() => copy('link')} className="min-h-11 rounded-xl border border-line bg-white font-bold text-slate-800">
          {copied === 'link' ? `✓ ${t('share.copied')}` : `🔗 ${t('share.copyLink')}`}
        </button>

        <div className="rounded-xl bg-white p-3 text-sm">
          <p className="mb-1 font-bold">{t('share.previewTitle')}</p>
          <p className="whitespace-pre-line text-slate-700">{message}</p>
        </div>
        <p className="text-xs text-slate-700">ℹ️ {t('share.note')}</p>
      </div>
    </details>
  )
}
