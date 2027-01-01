import { beforeEach, describe, expect, it } from 'vitest'
import { cleanCode, clearPendingReset, loadPendingReset, savePendingReset } from './resetCode'

describe('reset code', () => {
  beforeEach(() => localStorage.clear())

  it('accepts full-width digits and spaces', () => {
    expect(cleanCode('１２３ 456')).toBe('123456')
    expect(cleanCode('12-34ab56')).toBe('123456')
  })

  it('remembers the address for one hour', () => {
    savePendingReset('a@b.jp', 1000)
    expect(loadPendingReset(1000 + 59 * 60_000)).toBe('a@b.jp')
    expect(loadPendingReset(1000 + 60 * 60_000)).toBeNull()
    clearPendingReset()
    expect(loadPendingReset(1000)).toBeNull()
  })

  it('ignores broken storage', () => {
    localStorage.setItem('kinryu.resetEmail', '{oops')
    expect(loadPendingReset()).toBeNull()
  })
})
