import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const saved = vi.hoisted(() => ({ n: undefined as number | undefined }))
vi.mock('idb-keyval', () => ({
  createStore: () => ({}),
  set: async (_k: string, n: number) => {
    saved.n = n
  },
}))
import { setBadge, useAppBadge } from './appBadge'

const setAppBadge = vi.fn(async () => undefined)
const clearAppBadge = vi.fn(async () => undefined)
let visible: DocumentVisibilityState = 'visible'

beforeEach(() => {
  saved.n = undefined
  visible = 'visible'
  setAppBadge.mockClear()
  clearAppBadge.mockClear()
  Object.assign(navigator, { setAppBadge, clearAppBadge })
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
})
afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'setAppBadge')
  Reflect.deleteProperty(navigator, 'clearAppBadge')
})

describe('number on the app icon', () => {
  it('waits for the count, follows it and disappears at 0', async () => {
    const { rerender } = renderHook(({ n }: { n: number | undefined }) => useAppBadge(n), { initialProps: { n: undefined as number | undefined } })
    expect(saved.n).toBeUndefined()
    rerender({ n: 3 })
    await waitFor(() => expect(setAppBadge).toHaveBeenLastCalledWith(3))
    rerender({ n: 0 })
    await waitFor(() => expect(clearAppBadge).toHaveBeenCalledOnce())
    expect(saved.n).toBe(0)
  })

  it('leaves the number of the push worker alone while the app is hidden, corrects it when shown again', async () => {
    visible = 'hidden'
    renderHook(() => useAppBadge(2))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(setAppBadge).not.toHaveBeenCalled()
    visible = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(setAppBadge).toHaveBeenCalledWith(2))
  })

  it('does nothing on phones without the API (Android) and never throws', async () => {
    setAppBadge.mockRejectedValueOnce(new Error('denied'))
    await expect(setBadge(1)).resolves.toBeUndefined()
    Reflect.deleteProperty(navigator, 'setAppBadge')
    saved.n = undefined
    await setBadge(5)
    expect(saved.n).toBeUndefined()
  })
})
