import { useEffect, useState } from 'react'
import { getHealth } from '../api.ts'
import { PageHeading } from '../PageHeading.tsx'

type ApiStatus = 'checking' | 'online' | 'offline'

const statusStyles: Record<ApiStatus, { label: string; dot: string }> = {
  checking: { label: 'Checking API…', dot: 'bg-amber-400' },
  online: { label: 'API online', dot: 'bg-emerald-500' },
  offline: { label: 'API unreachable', dot: 'bg-rose-500' },
}

export function LandingPage() {
  const [status, setStatus] = useState<ApiStatus>('checking')

  useEffect(() => {
    // AbortController cancels the request if the component unmounts first.
    const controller = new AbortController()

    getHealth(controller.signal)
      .then((health) => setStatus(health.status === 'ok' ? 'online' : 'offline'))
      .catch(() => {
        if (!controller.signal.aborted) setStatus('offline')
      })

    return () => controller.abort()
  }, [])

  const { label, dot } = statusStyles[status]

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
      <title>Home | SnapURL-AI</title>
      <PageHeading className="text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
        SnapURL-AI
      </PageHeading>
      <p className="max-w-md text-lg text-slate-600">
        Shorten links, track clicks and understand where they lead.
      </p>
      <p
        className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 shadow-sm"
        role="status"
        aria-live="polite"
      >
        <span className={`size-2.5 rounded-full ${dot}`} aria-hidden="true" />
        {label}
      </p>
    </div>
  )
}
