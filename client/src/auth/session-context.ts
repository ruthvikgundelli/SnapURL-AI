import { createContext, useContext } from 'react'
import type { User } from '../api.ts'

export type Session =
  | { status: 'loading' }
  | { status: 'logged-in'; user: User }
  | { status: 'logged-out' }
  | { status: 'error' } // we couldn't find out, which is not the same as logged out

type SessionValue = {
  session: Session
  setSession: (session: Session) => void
  retry: () => void
}

export const SessionContext = createContext<SessionValue | null>(null)

export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (value === null) throw new Error('useSession must be used inside SessionProvider')
  return value
}
