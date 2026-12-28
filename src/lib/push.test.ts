import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn(async () => ({ error: null })))
vi.mock('./supabase', () => ({ supabase: { rpc } }))
import { currentSubscription, enablePush, PushNotReadyError } from './push'

const sub = (endpoint: string) => ({ endpoint, toJSON: () => ({ keys: { p256dh: 'k', auth: 'a' } }) })
function reg(state: 'active' | 'installing', existing: ReturnType<typeof sub> | null = null, name = 'new') {
  return { [state]: {}, pushManager: { getSubscription: async () => existing, subscribe: vi.fn(async () => sub(name)) } }
}
let main: ReturnType<typeof reg> | undefined
const register = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  rpc.mockClear()
  register.mockReset()
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: async () => 'granted' })
  vi.stubGlobal('PushManager', class {})
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => main, getRegistrations: async () => (main ? [main] : []), register },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})
async function run<T>(p: Promise<T>): Promise<T> {
  p.catch(() => undefined)
  await vi.advanceTimersByTimeAsync(20_000)
  return p
}

describe('enablePush', () => {
  it('uses the app worker when it runs', async () => {
    main = reg('active', null, 'main')
    expect(await run(enablePush())).toBe(true)
    expect(register).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith('save_push_subscription', expect.objectContaining({ p_endpoint: 'main' }))
  })

  it.each([
    ['still installing', () => reg('installing')],
    ['missing', () => undefined],
  ])('falls back to the small push worker when the app worker is %s', async (_name, make) => {
    main = make()
    register.mockResolvedValue(reg('active', null, 'small'))
    expect(await run(enablePush())).toBe(true)
    expect(register).toHaveBeenCalledWith('/push-sw.js', { scope: '/push/' })
    expect(rpc).toHaveBeenCalledWith('save_push_subscription', expect.objectContaining({ p_endpoint: 'small' }))
  })

  it('keeps an existing subscription, and says why when no worker starts', async () => {
    main = reg('active', sub('old'))
    expect((await currentSubscription())?.endpoint).toBe('old')
    main = undefined
    register.mockResolvedValue(reg('installing'))
    await expect(run(enablePush())).rejects.toThrow(PushNotReadyError)
    register.mockRejectedValue(new Error('blocked'))
    await expect(run(enablePush())).rejects.toThrow(/blocked/)
  })
})
