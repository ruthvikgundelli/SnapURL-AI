// The one place that calls the backend. Paths are same-origin, so the browser
// attaches the httpOnly session cookie by itself and no token appears here.

// Dates arrive as ISO strings, because JSON has no date type.
export type User = { id: string; email: string; name: string | null; createdAt: string }
export type Credentials = { email: string; password: string }

export type Link = {
  id: string
  code: string
  shortUrl: string
  originalUrl: string
  expiresAt: string | null
  createdAt: string
}
export type LinkPage = { links: Link[]; nextCursor: string | null }

export type Interval = 'day' | 'week' | 'month'
export type AnalyticsQuery = { timeZone: string; days: number; interval: Interval }

export type Report = {
  range: { timeZone: string; from: string; to: string; interval: Interval }
  totals: { inRange: number; allTime: number }
  series: { date: string; clicks: number }[]
  referrers: { referrer: string | null; clicks: number }[]
  otherReferrerClicks: number
  devices: { name: string; clicks: number }[]
  browsers: { name: string; clicks: number }[]
}
export type AccountReport = Report & {
  topLinks: { id: string; code: string; originalUrl: string; clicks: number }[]
}
export type LinkReport = Report & { link: Link }

export type Issue = { path: string; message: string }

// Every failed call throws this, except an aborted one.
export class ApiError extends Error {
  readonly status: number // 0 when no response arrived
  readonly issues: Issue[]
  readonly retryAfterSeconds: number | null

  constructor(status: number, message: string, issues: Issue[] = [], retryAfterSeconds: number | null = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.issues = issues
    this.retryAfterSeconds = retryAfterSeconds
  }
}

const LOGIN_PATH = '/api/auth/login'
let onUnauthorized: (() => void) | null = null

// Runs on any 401 except from login, so an expired session is handled in one place.
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler
}

function toApiError(res: Response, body: unknown): ApiError {
  const { error, issues } = (body ?? {}) as { error?: string; issues?: Issue[] }
  const retryAfterSeconds = Number(res.headers.get('Retry-After')) || null
  return new ApiError(res.status, error ?? 'Something went wrong. Please try again.', issues, retryAfterSeconds)
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // An abort is our own doing, so it is passed on as it is, not as an ApiError.
  const rethrowIfAborted = (error: unknown) => {
    if (init.signal?.aborted) throw error
  }
  const res = await fetch(path, init).catch((error: unknown) => {
    rethrowIfAborted(error)
    throw new ApiError(0, 'Could not reach the server. Please try again.')
  })
  if (res.status === 204) return undefined as T
  // A proxy may answer with an HTML page when the API is down.
  const body: unknown = await res.json().catch((error: unknown) => {
    rethrowIfAborted(error)
    return null
  })
  if (res.ok && body !== null) return body as T
  // A cancelled request's 401 is out of date and must not undo a newer login.
  if (res.status === 401 && path !== LOGIN_PATH && !init.signal?.aborted) onUnauthorized?.()
  throw toApiError(res, body)
}

const post = <T>(path: string, body: unknown) =>
  request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const analyticsParams = ({ timeZone, days, interval }: AnalyticsQuery) =>
  new URLSearchParams({ timeZone, days: String(days), interval })

export const getHealth = (signal?: AbortSignal) => request<{ status: string }>('/api/health', { signal })

export const getMe = (signal?: AbortSignal) => request<{ user: User }>('/api/auth/me', { signal })
export const register = (input: Credentials) => post<{ user: User }>('/api/auth/register', input)
export const login = (input: Credentials) => post<{ user: User }>(LOGIN_PATH, input)
export const logout = () => request<void>('/api/auth/logout', { method: 'POST' })

export const listLinks = (cursor: string | null, signal?: AbortSignal) =>
  request<LinkPage>(cursor === null ? '/api/links' : `/api/links?${new URLSearchParams({ cursor })}`, { signal })
export const createLink = (input: { url: string; alias?: string }) => post<Link>('/api/links', input)

export const getAccountAnalytics = (query: AnalyticsQuery, signal?: AbortSignal) =>
  request<AccountReport>(`/api/analytics?${analyticsParams(query)}`, { signal })
export const getLinkAnalytics = (id: string, query: AnalyticsQuery, signal?: AbortSignal) =>
  request<LinkReport>(`/api/analytics/links/${encodeURIComponent(id)}?${analyticsParams(query)}`, { signal })
