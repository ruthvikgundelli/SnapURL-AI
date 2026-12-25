import { useEffect, useState, type ReactNode } from 'react'
import { ApiError, getMe, setUnauthorizedHandler } from '../api.ts'
import { SessionContext, type Session } from './session-context.ts'

// The cookie is httpOnly, so asking the server is the only way to know who is logged in.
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setUnauthorizedHandler(() => setSession({ status: 'logged-out' }))
    return () => setUnauthorizedHandler(null)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    getMe(controller.signal)
      .then(({ user }) => {
        if (!controller.signal.aborted) setSession({ status: 'logged-in', user })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        const loggedOut = error instanceof ApiError && error.status === 401
        setSession({ status: loggedOut ? 'logged-out' : 'error' })
      })
    return () => controller.abort()
  }, [attempt])

  const retry = () => {
    setSession({ status: 'loading' })
    setAttempt((n) => n + 1) // runs the check above again
  }

  return <SessionContext value={{ session, setSession, retry }}>{children}</SessionContext>
}
