import { useEffect, useState } from 'react'
import { currentSubscription, pushSupport } from '../../lib/push'

type State = 'loading' | 'on' | 'off' | 'denied'

async function readState(): Promise<State> {
  if (pushSupport() !== 'ok') return 'off'
  if (Notification.permission === 'denied') return 'denied'
  try {
    return (await currentSubscription()) && Notification.permission === 'granted' ? 'on' : 'off'
  } catch {
    return 'off'
  }
}

export function usePushState() {
  const support = pushSupport()
  const [state, setState] = useState<State>('loading')
  const refresh = () => readState().then(setState)
  useEffect(() => {
    let alive = true
    void readState().then((s) => alive && setState(s))
    return () => {
      alive = false
    }
  }, [])
  return { support, state, refresh }
}
