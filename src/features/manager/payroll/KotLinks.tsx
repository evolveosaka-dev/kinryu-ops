import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ErrorBox, Spinner } from '../../../components/ui'
import { linkRows, unlinkedPeople, type KotLink, type LinkPerson, type LinkRow } from '../../../domain/kotLinks'
import { personName } from '../../../domain/paidLeave'
import { cx } from '../../../lib/cx'
import { errorMessage } from '../../../lib/format'
import { unwrap } from '../../../lib/queries'
import { supabase } from '../../../lib/supabase'

// シフト表の名前 ↔ KING OF TIME (table kot_links; refresh_kot_links fills it by 給与計算 code / unique name).

function yesterdayTokyo(): string {
  return new Date(Date.now() + 9 * 3600_000 - 86_400_000).toISOString().slice(0, 10)
}

function useKotLinks(enabled: boolean, months: string[]) {
  return useQuery({
    queryKey: ['payroll', 'kot-links', months.join(',')],
    enabled,
    queryFn: async () => {
      const [links, roster, emps, kotDays, shiftDays] = await Promise.all([
        supabase.from('kot_links').select('roster_name, kot_code, method'),
        supabase.from('staff_roster').select('name, active').order('name'),
        supabase.from('kot_employees').select('key, code, last_name, first_name, type_name').is('hidden_at', null).order('code'),
        supabase.from('kot_monthly').select('employee_key, month, working_days').in('month', months),
        // shifts up to yesterday only: KOT is read at 3:00, so the running month has KOT days up to yesterday
        supabase.rpc('roster_month_days', { p_from: months[0], p_to: yesterdayTokyo() }),
      ])
      for (const r of [links, roster, emps, kotDays, shiftDays]) if (r.error) throw new Error(r.error.message)
      const people: LinkPerson[] = (emps.data ?? []).map((e) => ({ code: e.code as string, key: e.key as string, type_name: e.type_name as string | null, name: personName(e as never) }))
      return {
        links: (links.data ?? []) as KotLink[],
        roster: ((roster.data ?? []) as { name: string; active: boolean }[]).filter((r) => r.active).map((r) => r.name),
        people,
        kotDays: (kotDays.data ?? []) as { employee_key: string; month: string; working_days: number | null }[],
        shiftDays: (shiftDays.data ?? []) as { roster_name: string; month: string; days: number }[],
      }
    },
  })
}

function LinkLine({ row, people, onSave, saving }: { row: LinkRow; people: LinkPerson[]; onSave: (code: string | null) => void; saving: boolean }) {
  const { t } = useTranslation('manager')
  const [edit, setEdit] = useState(false)
  const [pick, setPick] = useState(row.link?.kot_code ?? '')
  return (
    <li className={cx('rounded-xl bg-white p-2 ring-1', row.warn || !row.link ? 'ring-amber-300' : 'ring-line')}>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <b>{row.roster}</b> → {row.person ? <span>{row.person.code} {row.person.name}</span> : <span className="font-bold text-amber-800">{t('kotLinks.none')}</span>}
          {row.link && <span className="ml-1 rounded bg-slate-100 px-1 text-xs text-muted">{t(`kotLinks.method.${row.link.method}`)}</span>}
          <span className="block text-xs text-muted tabular-nums">
            {row.months.map((m) => `${Number(m.month.slice(5, 7))}: ${m.shiftDays ?? '—'}/${m.kotDays ?? '—'}`).join('  ')}
            {row.warn && <b className="ml-1 text-amber-800">⚠️ {t('kotLinks.diff', { n: row.maxDiff })}</b>}
          </span>
        </span>
        <button type="button" className="shrink-0 text-sm font-bold text-brand underline" onClick={() => setEdit(!edit)}>
          {t('kotLinks.edit')}
        </button>
      </div>
      {edit && (
        <div className="mt-2 flex flex-col gap-2">
          <select value={pick} onChange={(e) => setPick(e.target.value)} className="min-h-11 rounded-lg border border-line px-2">
            <option value="">{t('kotLinks.unlink')}</option>
            {people.map((p) => (
              <option key={p.code} value={p.code}>
                {p.code} {p.name}（{p.type_name}）
              </option>
            ))}
          </select>
          <Button disabled={saving} onClick={() => (onSave(pick || null), setEdit(false))}>
            {t('kotLinks.save')}
          </Button>
        </div>
      )}
    </li>
  )
}

export function KotLinksCard({ months }: { months: string[] }) {
  const { t } = useTranslation('manager')
  const queryClient = useQueryClient()
  const q = useKotLinks(true, months)
  // a name with no link and no shift in these months (e.g. someone who left) is left out
  const rows = useMemo(
    () => (q.data ? linkRows(q.data.roster, q.data.links, q.data.people, q.data.shiftDays, q.data.kotDays, months).filter((r) => r.person || r.months.some((m) => m.shiftDays)) : []),
    [q.data, months],
  )
  const save = useMutation({
    mutationFn: async ({ roster, code }: { roster: string; code: string | null }) => {
      unwrap(await supabase.from('kot_links').delete().eq('roster_name', roster))
      if (code) {
        unwrap(await supabase.from('kot_links').delete().eq('kot_code', code))
        unwrap(await supabase.from('kot_links').insert({ roster_name: roster, kot_code: code, method: 'manual' }))
      }
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  })
  const refresh = useMutation({
    mutationFn: async () => unwrap<number>(await supabase.rpc('refresh_kot_links')),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  })
  const free = q.data ? unlinkedPeople(q.data.people, q.data.links) : []
  const bad = rows.filter((r) => r.warn || !r.link)
  const sorted = [...bad, ...rows.filter((r) => !(r.warn || !r.link))]
  return (
    <details className="rounded-xl bg-white ring-1 ring-line">
      <summary className="cursor-pointer p-3 font-bold">
        🔗 {t('kotLinks.title')}
        <span className="ml-2 text-sm font-normal text-muted">
          {t('kotLinks.summary', { linked: rows.filter((r) => r.link).length, all: rows.length })}
          {bad.length > 0 && <b className="ml-1 text-amber-800">⚠️ {bad.length}</b>}
        </span>
      </summary>
      <div className="flex flex-col gap-2 p-3 pt-0 text-sm">
        <p className="rounded-lg bg-sky-50 p-2 text-sky-950 whitespace-pre-line">{t('kotLinks.how', { n: 3 })}</p>
        {q.isLoading && <Spinner />}
        {(q.error || save.error || refresh.error) && <ErrorBox message={errorMessage(q.error ?? save.error ?? refresh.error)} />}
        <ul className="flex flex-col gap-1">
          {sorted.map((r) => (
            <LinkLine key={r.roster} row={r} people={q.data?.people ?? []} saving={save.isPending} onSave={(code) => save.mutate({ roster: r.roster, code })} />
          ))}
        </ul>
        {free.length > 0 && (
          <p className="text-xs text-muted">
            {t('kotLinks.free')}: {free.map((p) => `${p.code} ${p.name}`).join('、')}
          </p>
        )}
        <Button variant="secondary" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
          🔄 {t('kotLinks.refresh')}
        </Button>
      </div>
    </details>
  )
}
