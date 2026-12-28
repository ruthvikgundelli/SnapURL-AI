import { Navigate, Outlet, useLocation } from 'react-router'
import { ErrorHeading } from '../PageHeading.tsx'
import { useSession } from './session-context.ts'

// Decides what to show, not what is allowed: the server checks every request itself.
export function RequireSession() {
  const { session, retry } = useSession()
  const location = useLocation()

  switch (session.status) {
    case 'loading':
      return (
        <>
          <title>Checking your session | SnapURL-AI</title>
          <p role="status" className="p-6 text-center text-slate-600">
            Checking your session…
          </p>
        </>
      )
    case 'error':
      return (
        <div className="flex flex-col items-center gap-4 p-6 text-center">
          <title>Couldn't check your session | SnapURL-AI</title>
          <ErrorHeading className="text-slate-700">We couldn't check whether you're logged in.</ErrorHeading>
          <button
            type="button"
            onClick={retry}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
          >
            Retry
          </button>
        </div>
      )
    case 'logged-out':
      // Router state, not the URL, so a crafted link can't choose where login leads.
      return <Navigate to="/login" replace state={{ from: location }} />
    case 'logged-in':
      return <Outlet />
  }
}
