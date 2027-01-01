import { useEffect, useState } from 'react'
import type { AnalyticsQuery, Report } from '../api.ts'
import { issueFor } from '../form-errors.ts'

export type LoadReport<T extends Report> = (query: AnalyticsQuery, signal: AbortSignal) => Promise<T>
type Result<T> = { request: AnalyticsQuery; report?: T; error?: unknown }

const browserTimeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

// The server sends calendar dates. new Date() reads them as midnight UTC, so they are
// formatted in UTC too; otherwise the Americas would see the day before.
export const formatDate = (date: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) =>
  new Date(date).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' })

// `load` must keep the same identity between renders, or every render asks again.
export function useAnalytics<T extends Report>(load: LoadReport<T>) {
  const [localZone] = useState(browserTimeZone)
  // A new object asks again, even with the same values.
  const [request, setRequest] = useState<AnalyticsQuery>({ timeZone: localZone, days: 30, interval: 'day' })
  // Kept with its request, so an answer to an older one is never shown as current.
  const [result, setResult] = useState<Result<T> | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    load(request, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) setResult({ request, report })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        const zoneRefused = request.timeZone !== 'UTC' && issueFor(error, 'timeZone') !== undefined
        if (zoneRefused) setRequest({ ...request, timeZone: 'UTC' })
        else setResult({ request, error })
      })
    return () => controller.abort()
  }, [load, request])

  const current = result?.request === request ? result : null // null while loading
  return {
    request,
    result: current,
    usingUtcInstead: request.timeZone !== localZone,
    change: (choice: Partial<Pick<AnalyticsQuery, 'days' | 'interval'>>) => setRequest({ ...request, ...choice }),
    refresh: () => {
      if (current) setRequest({ ...request })
    },
  }
}
