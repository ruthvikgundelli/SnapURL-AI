import { useEffect, useState } from 'react'

type ApiStatus = 'checking' | 'online' | 'offline'

const statusStyles: Record<ApiStatus, { label: string; dot: string }> = {
  checking: { label: 'Checking API…', dot: 'bg-amber-400' },
  online: { label: 'API online', dot: 'bg-emerald-500' },
  offline: { label: 'API unreachable', dot: 'bg-rose-500' },
}

function App() {
  const [status, setStatus] = useState<ApiStatus>('checking')

  useEffect(() => {
    // AbortController cancels the request if the component unmounts first.
    const controller = new AbortController()

    fetch('/api/health', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Health check failed: ${res.status}`)
        const body: unknown = await res.json()
        const ok =
          typeof body === 'object' &&
          body !== null &&
          'status' in body &&
          body.status === 'ok'
        setStatus(ok ? 'online' : 'offline')
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setStatus('offline')
      })

    return () => controller.abort()
  }, [])

  const { label, dot } = statusStyles[status]

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-slate-50 px-6 text-center">
      <h1 className="text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
        SnapURL-AI
      </h1>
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
    </main>
  )
}

export default App
