import { useEffect, useRef, useState } from 'react'
import { Link as RouterLink } from 'react-router'
import { ApiError, listLinks, type Link } from '../api.ts'
import { errorStyle, userMessage } from '../form-errors.ts'
import { CopyButton } from '../links/CopyButton.tsx'
import { CreateLinkForm } from '../links/CreateLinkForm.tsx'
import { PageHeading } from '../PageHeading.tsx'

type Status = { name: 'loading' } | { name: 'ready' } | { name: 'error'; message: string }

const buttonStyle =
  'self-start rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-60'

// A 400 here is about our own query, so its message means nothing to the user.
const listMessage = (error: unknown) =>
  userMessage(error instanceof ApiError && error.status === 400 ? null : error)

function useLinks() {
  const [links, setLinks] = useState<Link[]>([])
  const [status, setStatus] = useState<Status>({ name: 'loading' })
  // The page to fetch; null is the first one. A new object fetches again, even the same page.
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null })
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const focusIndex = useRef<number | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    listLinks(request.cursor, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return
        // The Load more button may disappear, so focus moves to the first new row,
        // unless the user has already moved it elsewhere.
        const idle = document.activeElement === document.body || document.activeElement === moreRef.current
        if (request.cursor !== null && idle) focusIndex.current = listRef.current?.children.length ?? null
        setLinks((current) => [...current, ...page.links.filter(({ id }) => !current.some((link) => link.id === id))])
        setNextCursor(page.nextCursor)
        setStatus({ name: 'ready' })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setStatus({ name: 'error', message: listMessage(error) })
      })
    return () => controller.abort()
  }, [request])

  useEffect(() => {
    if (focusIndex.current === null) return
    listRef.current?.children[focusIndex.current]?.querySelector('a')?.focus()
    focusIndex.current = null
  }, [links])

  const load = (cursor: string | null) => {
    setStatus({ name: 'loading' })
    setRequest({ cursor })
  }

  // The first page may already include it, if that page was still loading.
  const addLink = (link: Link) =>
    setLinks((current) => (current.some(({ id }) => id === link.id) ? current : [link, ...current]))

  return {
    links,
    status,
    nextCursor,
    listRef,
    moreRef,
    addLink,
    loadMore: () => load(nextCursor),
    retry: () => load(request.cursor),
  }
}

const external = { target: '_blank', rel: 'noopener noreferrer' }

function LinkRow({ link }: { link: Link }) {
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
    </li>
  )
}

export function LinksPage() {
  const { links, status, nextCursor, listRef, moreRef, addLink, loadMore, retry } = useLinks()
  const loading = status.name === 'loading'

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <title>My Links | SnapURL-AI</title>
      <PageHeading>My Links</PageHeading>
      <CreateLinkForm onCreated={addLink} />
      <ul ref={listRef} className="flex flex-col gap-4">
        {links.map((link) => (
          <LinkRow key={link.id} link={link} />
        ))}
      </ul>
      <div role="status" className="text-slate-600">
        {loading && nextCursor === null && <p>Loading your links…</p>}
        {status.name === 'ready' && links.length === 0 && <p>You have no links yet. Create your first one above.</p>}
      </div>
      {status.name === 'error' && (
        <>
          <p role="alert" className={errorStyle}>{status.message}</p>
          <button type="button" onClick={retry} className={buttonStyle}>Retry</button>
        </>
      )}
      {status.name !== 'error' && nextCursor !== null && (
        <button ref={moreRef} type="button" onClick={loadMore} disabled={loading} className={buttonStyle}>
          {loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </div>
  )
}
