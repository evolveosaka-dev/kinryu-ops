import { describe, expect, it } from 'vitest'
import { pickRole, segAt, segNext, storeLeads, type StoreLeadRow } from './storeLeads'

const row = (roster_name: string, start: number, end: number, lead_role: 'chief' | 'sub', lead_rank: number | null, store_mark = '⑤'): StoreLeadRow => ({
  business_date: '2027-01-02',
  shift: 'early',
  store_mark,
  roster_name,
  start_min: start * 60,
  end_min: end * 60,
  lead_role,
  lead_rank,
})

describe('pickRole', () => {
  it('7–11 and 11–17 → two people, each for their part', () => {
    expect(pickRole([row('ミドリ', 11, 17, 'sub', 6), row('アカ', 7, 11, 'sub', 1)], 'sub')).toEqual([
      { name: 'アカ', from: 420, to: 660 },
      { name: 'ミドリ', from: 660, to: 1020 },
    ])
  })

  it('several at the same time → only the first by priority', () => {
    // 「アカ・アオ・ミドリ」: アカ 7–11, アオ 7–17, ミドリ 11–17
    const rows = [row('アオ', 7, 17, 'sub', 5), row('ミドリ', 11, 17, 'sub', 6), row('アカ', 7, 11, 'sub', 1)]
    expect(pickRole(rows, 'sub')).toEqual([
      { name: 'アカ', from: 420, to: 660 },
      { name: 'アオ', from: 660, to: 1020 },
    ])
  })

  it('one person for the whole shift is one line; no rank comes last', () => {
    expect(pickRole([row('キタ', 7, 17, 'chief', null), row('ミナミ', 7, 17, 'chief', 1)], 'chief')).toEqual([{ name: 'ミナミ', from: 420, to: 1020 }])
  })

  it('a gap stays a gap', () => {
    expect(pickRole([row('シロ', 7, 11, 'sub', 8), row('クロ', 13, 17, 'sub', 9)], 'sub')).toEqual([
      { name: 'シロ', from: 420, to: 660 },
      { name: 'クロ', from: 780, to: 1020 },
    ])
  })
})

describe('storeLeads', () => {
  const rows = [row('ニシ', 11, 17, 'chief', 4), row('ミナミ', 7, 17, 'chief', 1, '①'), row('アカ', 7, 11, 'sub', 1)]
  it('per store; absent when nobody of either list works there', () => {
    expect(storeLeads(rows, '2027-01-02', 'early', '⑤')).toEqual({
      chief: [{ name: 'ニシ', from: 660, to: 1020 }],
      sub: [{ name: 'アカ', from: 420, to: 660 }],
      absent: false,
    })
    expect(storeLeads(rows, '2027-01-02', 'middle', '⑤').absent).toBe(true)
  })

  it('now / next', () => {
    const { sub } = storeLeads([row('アカ', 7, 11, 'sub', 1), row('ミドリ', 11, 17, 'sub', 6)], '2027-01-02', 'early', '⑤')
    expect(segAt(sub, 600)?.name).toBe('アカ')
    expect(segNext(sub, 600)?.name).toBe('ミドリ')
    expect(segAt(sub, 660)?.name).toBe('ミドリ')
    expect(segNext(sub, 700)).toBeUndefined()
  })
})
