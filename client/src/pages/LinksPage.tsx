import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link as RouterLink } from 'react-router'
import { ApiError, listLinks, type Link } from '../api.ts'
import { errorStyle, userMessage } from '../form-errors.ts'
import { CopyButton } from '../links/CopyButton.tsx'
import { CreateLinkForm } from '../links/CreateLinkForm.tsx'
import { ProfileTitleControl } from '../links/ProfileTitleControl.tsx'
import { PageHeading } from '../PageHeading.tsx'

type Status = { name: 'first-load' | 'loading' | 'ready' } | { name: 'error'; message: string }

// The width fits every label, so the button never shrinks away from a second click.
// Only the label dims while loading: opacity would fade the focus outline too.
const buttonStyle =
  'min-w-28 shrink-0 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 aria-disabled:bg-slate-900 aria-disabled:text-slate-400'

// The usual double-click time. A second click this soon was meant for the button.
const STRAY_CLICK_MS = 500

// A 400 here is about our own query, so its message means nothing to the user.
const listMessage = (error: unknown) =>
  userMessage(error instanceof ApiError && error.status === 400 ? null : error)

function useLinks() {
  const [links, setLinks] = useState<Link[]>([])
  const [status, setStatus] = useState<Status>({ name: 'first-load' })
  // The page to fetch; null is the first one. A new object fetches again, even the same page.
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null })
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const emptyRef = useRef<HTMLParagraphElement>(null)
  const focusIndex = useRef<number | null>(null)
  // Where the button was when a mouse click started the request, and when the rows that replaced it arrived.
  const pressedSpot = useRef<DOMRect | null>(null)
  const loadedAt = useRef(0)

  useEffect(() => {
    const controller = new AbortController()
    listLinks(request.cursor, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return
        // The button may disappear, so focus moves to the first new row,
        // unless the user has already moved it elsewhere.
        if (document.activeElement === moreRef.current) focusIndex.current = listRef.current?.children.length ?? null
        setLinks((current) => [...current, ...page.links.filter(({ id }) => !current.some((link) => link.id === id))])
        setNextCursor(page.nextCursor)
        setStatus({ name: 'ready' })
        loadedAt.current = performance.now()
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setStatus({ name: 'error', message: listMessage(error) })
      })
    return () => controller.abort()
  }, [request])

  useEffect(() => {
    const index = focusIndex.current
    focusIndex.current = null
    // Check again: the user may have moved focus since. If the button is gone, the body has its focus.
    if (index === null || document.activeElement !== (moreRef.current ?? document.body)) return
    const row = listRef.current?.children[index]
    // Nothing new: focus stays on the button, or moves if the button is gone.
    const fallback = moreRef.current ?? emptyRef.current ?? listRef.current?.lastElementChild?.querySelector('a')
    ;(row?.querySelector('a') ?? fallback)?.focus()
  }, [links])

  const load = (event: MouseEvent, cursor: string | null) => {
    if (status.name === 'loading') return
    // A keyboard click has detail 0, and no second mouse click follows it.
    pressedSpot.current = event.detail === 0 ? null : event.currentTarget.getBoundingClientRect()
    setStatus({ name: 'loading' })
    setRequest({ cursor })
  }

  // Rapid clicks on the button must not open the link that takes its place.
  const ignoreStrayClick = (event: MouseEvent) => {
    const spot = pressedSpot.current
    if (!spot || event.detail === 0 || performance.now() - loadedAt.current >= STRAY_CLICK_MS) return
    const { clientX: x, clientY: y } = event
    if (x < spot.left || x > spot.right || y < spot.top || y > spot.bottom) return
    event.preventDefault()
    event.stopPropagation()
  }

  // The first page may already include it, if that page was still loading.
  const addLink = (link: Link) =>
    setLinks((current) => (current.some(({ id }) => id === link.id) ? current : [link, ...current]))

  const replaceLink = (link: Link) =>
    setLinks((current) => current.map((old) => (old.id === link.id ? link : old)))

  return {
    links,
    status,
    nextCursor,
    listRef,
    moreRef,
    emptyRef,
    addLink,
    replaceLink,
    ignoreStrayClick,
    loadMore: (event: MouseEvent) => load(event, nextCursor),
    retry: (event: MouseEvent) => load(event, request.cursor),
  }
}

const external = { target: '_blank', rel: 'noopener noreferrer' }

function LinkRow({ link, onChanged }: { link: Link; onChanged: (link: Link) => void }) {
  // The time the row first appeared; the label doesn't change while the page is open.
  const [now] = useState(() => Date.now())
  // The server also stops redirecting at exactly this moment.
  const expired = link.expiresAt !== null && Date.parse(link.expiresAt) <= now
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-md border border-slate-200 bg-white p-4">
      <a href={link.shortUrl} {...external} className="font-medium break-all text-slate-900 underline">
        {link.shortUrl}
      </a>
      <a href={link.originalUrl} {...external} className="text-sm break-all text-slate-700 underline hover:text-slate-900">
        {link.originalUrl}
      </a>
      <RouterLink
        to={`/links/${encodeURIComponent(link.id)}/analytics`}
        aria-label={`Analytics for ${link.shortUrl}`}
        className="self-start text-sm text-slate-700 underline hover:text-slate-900"
      >
        Analytics
      </RouterLink>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
        <span>
          Created{' '}
          <time dateTime={link.createdAt}>
            {new Date(link.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
          </time>
        </span>
        {expired && <span className="rounded-full bg-slate-200 px-2 py-0.5 font-medium text-slate-900">Expired</span>}
      </p>
      <CopyButton shortUrl={link.shortUrl} />
      <ProfileTitleControl link={link} expired={expired} onChanged={onChanged} />
    </li>
  )
}

export function LinksPage() {
  const { links, status, nextCursor, listRef, moreRef, emptyRef, addLink, replaceLink, ignoreStrayClick, loadMore, retry } =
    useLinks()
  const loading = status.name === 'loading'
  const failed = status.name === 'error'

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <title>My Links | SnapURL-AI</title>
      <PageHeading>My Links</PageHeading>
      <CreateLinkForm onCreated={addLink} />
      <ul ref={listRef} onClickCapture={ignoreStrayClick} className="flex flex-col gap-4">
        {links.map((link) => (
          <LinkRow key={link.id} link={link} onChanged={replaceLink} />
        ))}
      </ul>
      <div role="status" className="text-slate-600">
        {status.name === 'first-load' && <p>Loading your links…</p>}
        {status.name === 'ready' && links.length === 0 && (
          <p ref={emptyRef} tabIndex={-1}>You have no links yet. Create your first one above.</p>
        )}
      </div>
      {/* One button for both, and aria-disabled instead of disabled, so it keeps focus.
          The error sits beside it in a row tall enough for both, so removing it moves nothing. */}
      {(loading || failed || nextCursor !== null) && (
        <div className="flex min-h-15 items-start gap-3 sm:min-h-10">
          <button
            ref={moreRef}
            type="button"
            onClick={failed ? retry : loadMore}
            aria-disabled={loading}
            className={buttonStyle}
          >
            {loading ? 'Loading…' : failed ? 'Retry' : 'Load more'}
          </button>
          {failed && <p role="alert" className={errorStyle}>{status.message}</p>}
        </div>
      )}
    </div>
  )
}
