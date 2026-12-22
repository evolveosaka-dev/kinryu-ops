import { describe, expect, it } from 'vitest'
import { segAt, segNext, shiftDuty, type StoreLeadRow } from './storeLeads'

const D = '2027-01-05'
const row = (roster_name: string, store_mark: string, s: number, e: number, lead_role: 'chief' | 'sub', lead_rank: number): StoreLeadRow => ({
  business_date: D,
  shift: 'early',
  store_mark,
  roster_name,
  start_min: s * 60,
  end_min: e * 60,
  lead_role,
  lead_rank,
})

describe('shiftDuty: one 責任者 for both stores, a サブ責任者 at the other store', () => {
  it('chief at one store, sub at the other', () => {
    const d = shiftDuty([row('アカ', '⑤', 7, 17, 'chief', 1), row('シロ', '①', 7, 17, 'sub', 1), row('クロ', '⑤', 7, 17, 'sub', 2)], D, 'early')
    expect(d.chief).toEqual([{ from: 420, to: 1020, name: 'アカ', store: '⑤', acting: false }])
    expect(d.stores['⑤']).toEqual([{ from: 420, to: 1020, role: 'chief', name: 'アカ', acting: false }])
    expect(d.stores['①']).toEqual([{ from: 420, to: 1020, role: 'sub', name: 'シロ' }])
    expect(d.missing).toBe(false)
  })

  it('two chiefs at the same time: only the first is 責任者; the other store still needs a サブ', () => {
    const d = shiftDuty([row('アオ', '①', 7, 17, 'chief', 2), row('アカ', '⑤', 7, 17, 'chief', 1), row('シロ', '①', 7, 17, 'sub', 3)], D, 'early')
    expect(d.chief.map((c) => c.name)).toEqual(['アカ'])
    expect(d.stores['①']![0]).toMatchObject({ role: 'sub', name: 'シロ' })
  })

  it('without a サブ there, a 責任者-list person at that store runs it', () => {
    const d = shiftDuty([row('アオ', '①', 7, 17, 'chief', 2), row('アカ', '⑤', 7, 17, 'chief', 1)], D, 'early')
    expect(d.stores['①']![0]).toMatchObject({ role: 'sub', name: 'アオ' })
  })

  it('no 責任者-list person: the first サブ becomes 責任者, the next サブ runs the other store', () => {
    const d = shiftDuty([row('クロ', '①', 7, 17, 'sub', 2), row('シロ', '⑤', 7, 17, 'sub', 1), row('ミドリ', '①', 7, 17, 'sub', 5)], D, 'early')
    expect(d.chief[0]).toMatchObject({ name: 'シロ', store: '⑤', acting: true })
    expect(d.stores['①']![0]).toMatchObject({ role: 'sub', name: 'クロ' })
  })

  it('7–11 / 11–17 hand-overs', () => {
    const d = shiftDuty(
      [row('アカ', '⑤', 9, 17, 'chief', 1), row('シロ', '⑤', 7, 11, 'sub', 1), row('クロ', '①', 7, 11, 'sub', 2), row('ニシ', '①', 11, 17, 'sub', 5)],
      D,
      'early',
    )
    expect(d.chief.map((c) => [c.name, c.from / 60, c.to / 60])).toEqual([
      ['シロ', 7, 9],
      ['アカ', 9, 17],
    ])
    expect(d.stores['①']!.map((s) => [s.name, s.from / 60, s.to / 60])).toEqual([
      ['クロ', 7, 11],
      ['ニシ', 11, 17],
    ])
    expect(d.missing).toBe(false)
  })

  it('不在: a store with nobody of the lists, and nobody at all', () => {
    const d = shiftDuty([row('アカ', '⑤', 7, 17, 'chief', 1)], D, 'early')
    expect(d.stores['①']).toEqual([{ from: 420, to: 1020, role: null, name: null }])
    expect(d.missing).toBe(true)
    const e = shiftDuty([], D, 'early')
    expect(e.empty).toBe(true)
    expect(e.chief).toEqual([{ from: 420, to: 1020, name: null, store: null, acting: false }])
    const late = shiftDuty([{ ...row('アカ', '⑤', 23, 31, 'chief', 1), shift: 'late' }], D, 'late')
    expect(late.chief[0]).toMatchObject({ from: 1380, to: 1860, name: 'アカ' })
  })

  it("a manager's choice covers the whole shift and wins over the rule", () => {
    const pick = (name: string, store: string, role: 'chief' | 'sub', profile_id: string | null = null): StoreLeadRow => ({
      ...row(name, store, 7, 17, role, 0),
      lead_rank: null,
      manual: true,
      profile_id,
    })
    // nobody of the lists at ①: 不在 until a サブ is chosen
    const base = [row('アカ', '⑤', 7, 17, 'chief', 1), row('クロ', '⑤', 7, 12, 'sub', 2)]
    expect(shiftDuty(base, D, 'early').missing).toBe(true)
    const d = shiftDuty([...base, pick('ゴン', '①', 'sub', 'p1')], D, 'early')
    expect(d.missing).toBe(false)
    expect(d.stores['①']).toEqual([{ from: 420, to: 1020, role: 'sub', name: 'ゴン', manual: true, profileId: 'p1' }])
    // a chosen 責任者 replaces the rule's 責任者; the rule's one may then run the other store
    const c = shiftDuty([row('アカ', '⑤', 7, 17, 'chief', 1), row('シロ', '①', 7, 17, 'chief', 2), pick('ゴン', '①', 'chief')], D, 'early')
    expect(c.chief).toEqual([{ from: 420, to: 1020, name: 'ゴン', store: '①', acting: false, manual: true }])
    expect(c.stores['⑤']).toEqual([{ from: 420, to: 1020, role: 'sub', name: 'アカ' }])
    // only manual rows: not empty
    expect(shiftDuty([pick('ゴン', '①', 'chief')], D, 'early').empty).toBe(false)
  })

  it('segAt / segNext', () => {
    const segs = [
      { name: 'A', from: 420, to: 660 },
      { name: 'B', from: 660, to: 1020 },
    ]
    expect(segAt(segs, 500)?.name).toBe('A')
    expect(segNext(segs, 500)?.name).toBe('B')
    expect(segNext(segs, 700)).toBeUndefined()
  })
})
