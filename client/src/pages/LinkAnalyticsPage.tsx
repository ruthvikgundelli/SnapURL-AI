import { useCallback, useEffect, useRef, useState } from 'react'
import { Link as RouterLink, useParams } from 'react-router'
import { AnalyticsReport } from '../analytics/AnalyticsReport.tsx'
import { ApiError, getLinkAnalytics, type AnalyticsQuery, type Link } from '../api.ts'
import { CopyButton } from '../links/CopyButton.tsx'

const external = { target: '_blank', rel: 'noopener noreferrer' }

function LinkDetails({ link }: { link: Link }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <a href={link.shortUrl} {...external} className="font-medium break-all text-slate-900 underline">
        {link.shortUrl}
      </a>
      <a href={link.originalUrl} {...external} className="text-sm break-all text-slate-700 underline hover:text-slate-900">
        {link.originalUrl}
      </a>
      <CopyButton shortUrl={link.shortUrl} />
    </div>
  )
}

// The same for a wrong address, a deleted link and someone else's link, so it doesn't say which.
function LinkNotFound() {
  const headingRef = useRef<HTMLHeadingElement>(null)
  // The control the user was on is gone, for example Refresh.
  useEffect(() => headingRef.current?.focus(), [])
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <title>Link not found | SnapURL-AI</title>
      <h1 ref={headingRef} tabIndex={-1} className="text-3xl font-bold tracking-tight text-slate-900">
        Link not found
      </h1>
      <RouterLink to="/links" className="text-slate-700 underline hover:text-slate-900">
        Go to My Links
      </RouterLink>
    </div>
  )
}

function LinkAnalytics({ id }: { id: string }) {
  const [link, setLink] = useState<Link | null>(null)
  const [notFound, setNotFound] = useState(false)
  // useAnalytics needs the same function on every render.
  const load = useCallback(
    async (query: AnalyticsQuery, signal: AbortSignal) => {
      try {
        const report = await getLinkAnalytics(id, query, signal)
        if (!signal.aborted) setLink(report.link)
        return report
      } catch (error) {
        if (!signal.aborted && error instanceof ApiError && error.status === 404) setNotFound(true)
        throw error
      }
    },
    [id],
  )

  if (notFound) return <LinkNotFound />
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <RouterLink to="/links" className="self-start text-sm text-slate-700 underline hover:text-slate-900">
        My Links
      </RouterLink>
      <title>Link analytics | SnapURL-AI</title>
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">Link analytics</h1>
      {link && <LinkDetails link={link} />}
      <AnalyticsReport load={load}>{() => null}</AnalyticsReport>
    </div>
  )
}

export function LinkAnalyticsPage() {
  const { id } = useParams()
  // A new key starts again with empty state, so one link's details never show under another.
  return <LinkAnalytics key={id} id={id!} />
}
