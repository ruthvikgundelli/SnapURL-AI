import { startTransition, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router'
import { ApiError, logout } from './api.ts'
import { useSession, type Session } from './auth/session-context.ts'
import { PageHeadings } from './PageHeading.tsx'

const linkStyle = 'text-sm text-slate-700 underline hover:text-slate-900'

function useLogout() {
  const { session, setSession } = useSession()
  const navigate = useNavigate()
  const [sending, setSending] = useState(false)
  // Kept with the session it is about, so it disappears when that session changes.
  const [notice, setNotice] = useState<{ text: string; session: Session } | null>(null)

  // The router navigates in a transition, which React may apply after an ordinary
  // update. Clearing the session on its own could therefore come first, and
  // RequireSession would send the user to /login. One transition applies both together.
  const leave = (warning?: string) =>
    startTransition(() => {
      const loggedOut: Session = { status: 'logged-out' }
      navigate('/')
      setSession(loggedOut)
      setSending(false)
      if (warning) setNotice({ text: warning, session: loggedOut })
    })

  const logOut = async () => {
    setSending(true)
    setNotice(null)
    try {
      await logout()
      leave()
    } catch (error) {
      // On a 500 the server has already cleared this browser's cookie.
      if (error instanceof ApiError && error.status === 500) {
        return leave("You're logged out here, but other devices may still be logged in.")
      }
      setNotice({ text: "We couldn't log you out. Please try again.", session })
      setSending(false)
    }
  }

  return { logOut, sending, message: notice?.session === session ? notice.text : null }
}

export function Layout() {
  const { session } = useSession()
  const { state } = useLocation() // passed on, so logging in still returns to the requested page
  const { logOut, sending, message } = useLogout()
  const mainRef = useRef<HTMLElement>(null)
  return (
    <div className="flex min-h-svh flex-col bg-slate-50">
      <a
        href="#main"
        onClick={(event) => {
          // Following the link would add a history entry without the page to return to after login.
          event.preventDefault()
          mainRef.current?.focus()
        }}
        className="absolute top-2 left-6 -translate-y-16 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white focus:translate-y-0"
      >
        Skip to main content
      </a>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 bg-white px-6 py-4">
        <Link to="/" className="mr-auto font-bold text-slate-900">
          SnapURL-AI
        </Link>
        {session.status === 'logged-in' && (
          <>
            <Link to="/dashboard" className={linkStyle}>Dashboard</Link>
            <Link to="/links" className={linkStyle}>My Links</Link>
            <Link to="/profile" className={linkStyle}>Profile</Link>
            <button onClick={logOut} disabled={sending} className={`${linkStyle} disabled:opacity-60`}>
              Log out on all devices
            </button>
          </>
        )}
        {(session.status === 'logged-out' || session.status === 'error') && (
          <>
            <Link to="/login" state={state} className={linkStyle}>Log in</Link>
            <Link to="/register" state={state} className={linkStyle}>Register</Link>
          </>
        )}
      </header>
      {message && <p role="alert" className="border-b border-red-200 bg-red-50 px-6 py-3 text-sm text-red-800">{message}</p>}
      <main id="main" ref={mainRef} tabIndex={-1} className="flex flex-1 flex-col">
        <PageHeadings>
          <Outlet />
        </PageHeadings>
      </main>
    </div>
  )
}
