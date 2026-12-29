import { useCallback, useEffect, useRef, useState } from 'react'
import { preview } from './preview'

export interface User {
  id: string
  username: string
}

let activeUser = 'guest'
export async function projectFetch(input: string, options: RequestInit = {}) {
  if (preview) throw new Error('公开演示仅使用内置示例。')
  const headers = new Headers(options.headers)
  headers.set('X-Workbench-User', activeUser)
  const response = await fetch(input, { ...options, headers })
  if (response.status === 401 && !options.signal?.aborted)
    window.dispatchEvent(new Event('workbench-session-changed'))
  return response
}

export async function authenticate(
  action: 'login' | 'register' | 'logout' | 'session',
  credentials?: { username: string; password: string; inviteCode?: string },
  signal?: AbortSignal,
): Promise<User | null> {
  if (preview) return null
  const response = await fetch('/api/auth/' + action, {
    method: action === 'session' ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: credentials ? JSON.stringify(credentials) : undefined,
    signal,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data || !('user' in data))
    throw new Error(data?.error || '账号服务暂时不可用，请稍后重试。')
  return data.user
}

export function useSession() {
  const [user, setUser] = useState<User | null>()
  const [error, setError] = useState(false)
  const channel = useRef<BroadcastChannel | null>(null)
  const pending = useRef<AbortController | null>(null)
  const apply = useCallback((next: User | null, path?: string) => {
    pending.current?.abort()
    if (path) history.replaceState(null, '', '#' + path)
    activeUser = next?.id ?? 'guest'
    setUser(next)
    setError(false)
  }, [])
  const check = useCallback(async () => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    try {
      const next = await authenticate('session', undefined, controller.signal)
      if (!controller.signal.aborted) apply(next)
    } catch {
      if (!controller.signal.aborted) setError(true)
    }
  }, [apply])
  useEffect(() => {
    void check()
    const sync = () => {
      if (!document.hidden) void check()
    }
    if (!preview && 'BroadcastChannel' in window) {
      channel.current = new BroadcastChannel('bid-desk-session')
      channel.current.onmessage = check
    }
    window.addEventListener('workbench-session-changed', check)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pageshow', sync)
    return () => {
      pending.current?.abort()
      channel.current?.close()
      window.removeEventListener('workbench-session-changed', check)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pageshow', sync)
    }
  }, [check])
  function change(next: User | null, path = '/') {
    apply(next, path)
    channel.current?.postMessage('changed')
  }
  return { user, error, check, change }
}
