import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, getPublicProfile, type PublicProfile } from '../api.ts'
import { userMessage } from '../form-errors.ts'
import { LoadingStatus } from '../LoadingStatus.tsx'
import { ErrorHeading, PageHeading } from '../PageHeading.tsx'
import { ProfileLinks } from '../profile/ProfileLinks.tsx'

type State =
  | { name: 'loading' }
  | { name: 'ready'; profile: PublicProfile; keepFocus: boolean }
  | { name: 'failed'; error: unknown; keepFocus: boolean }

// Retry disappears when pressed, which leaves focus on the body, or on main if the page was clicked.
// Anything else is a control the visitor chose since.
const hasChosenControl = () => document.activeElement?.matches('body, main') === false

// The same for a private, an unknown and a malformed name, so it doesn't say which.
function ProfileNotFound({ keepFocus }: { keepFocus: boolean }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <title>Profile not found | SnapURL-AI</title>
      <PageHeading keepFocus={keepFocus}>Profile not found</PageHeading>
      <Link to="/" className="text-slate-700 underline hover:text-slate-900">
        Go to the home page
      </Link>
    </div>
  )
}

function LoadError({ error, keepFocus, onRetry }: { error: unknown; keepFocus: boolean; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 p-6 text-center">
      <title>Couldn't load this profile | SnapURL-AI</title>
      <ErrorHeading className="text-slate-700" keepFocus={keepFocus}>{userMessage(error)}</ErrorHeading>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
      >
        Retry
      </button>
    </div>
  )
}

// Everything here was written by the profile's owner, so it is only ever shown as plain text.
function Profile({ profile: { username, displayName, bio, links }, keepFocus }: { profile: PublicProfile; keepFocus: boolean }) {
  const handle = `@${username}`
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10 wrap-anywhere">
      <title>{`${displayName ? `${displayName} (${handle})` : handle} | SnapURL-AI`}</title>
      <div className="flex flex-col gap-2">
        <PageHeading keepFocus={keepFocus}>{displayName ?? handle}</PageHeading>
        {displayName && <p className="text-slate-600">{handle}</p>}
        {bio && <p className="whitespace-pre-line text-slate-700">{bio}</p>}
      </div>
      <section className="flex flex-col gap-3">
        <h2 id="profile-links" className="text-lg font-semibold text-slate-900">Links</h2>
        {links.length > 0 ? (
          <ProfileLinks links={links} labelledBy="profile-links" sameTab />
        ) : (
          <p className="text-slate-600">No links here yet.</p>
        )}
      </section>
    </div>
  )
}

function ProfileLoader({ username }: { username: string }) {
  const [state, setState] = useState<State>({ name: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const keepFocus = () => attempt > 0 && hasChosenControl()
    getPublicProfile(username, controller.signal)
      .then((profile) => {
        if (!controller.signal.aborted) setState({ name: 'ready', profile, keepFocus: keepFocus() })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ name: 'failed', error, keepFocus: keepFocus() })
      })
    return () => controller.abort()
  }, [username, attempt])

  const retry = () => {
    setState({ name: 'loading' })
    setAttempt((n) => n + 1) // runs the request above again
  }

  if (state.name === 'ready') return <Profile profile={state.profile} keepFocus={state.keepFocus} />
  if (state.name === 'loading') {
    return (
      <div className="p-6 text-center">
        <title>Loading profile | SnapURL-AI</title>
        <LoadingStatus>Loading profile…</LoadingStatus>
      </div>
    )
  }
  if (state.error instanceof ApiError && state.error.status === 404) return <ProfileNotFound keepFocus={state.keepFocus} />
  return <LoadError error={state.error} keepFocus={state.keepFocus} onRetry={retry} />
}

export function PublicProfilePage() {
  const { username } = useParams()
  return (
    <>
      {/* Asks search engines not to list the page. It doesn't protect anything: the server decides who sees what. */}
      <meta name="robots" content="noindex" />
      {/* A new key starts again with empty state, so one profile never shows under another name. */}
      <ProfileLoader key={username} username={username!} />
    </>
  )
}
