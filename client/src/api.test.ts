import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  createLink,
  getAccountAnalytics,
  getAnalysis,
  getHealth,
  getLink,
  getLinkAnalytics,
  getMe,
  getProfile,
  getPublicProfile,
  listLinks,
  login,
  logout,
  register,
  requestAnalysis,
  saveProfile,
  setProfileTitle,
  setUnauthorizedHandler,
} from './api.ts'

const user = { id: 'u1', email: 'a@example.com', name: null, createdAt: '2026-12-01T00:00:00.000Z' }
const credentials = { email: 'a@example.com', password: 'a test password' }
const query = { timeZone: 'Asia/Kolkata', days: 30, interval: 'day' } as const

function stubFetch(respond: () => Response | Promise<Response>) {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(respond()))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

// Resolves to the ApiError a call fails with, and fails the test for anything else.
async function apiErrorOf(call: Promise<unknown>): Promise<ApiError> {
  const error = await call.then(
    () => expect.fail('expected the call to fail'),
    (reason: unknown) => reason,
  )
  if (!(error instanceof ApiError)) throw error
  return error
}

afterEach(() => setUnauthorizedHandler(null))

describe('requests', () => {
  it.each([
    ['getHealth', () => getHealth(), '/api/health'],
    ['getMe', () => getMe(), '/api/auth/me'],
    ['listLinks, first page', () => listLinks(null), '/api/links'],
    ['listLinks, next page', () => listLinks('a+b/c='), '/api/links?cursor=a%2Bb%2Fc%3D'],
    [
      'getAccountAnalytics',
      () => getAccountAnalytics(query),
      '/api/analytics?timeZone=Asia%2FKolkata&days=30&interval=day',
    ],
    [
      'getLinkAnalytics',
      () => getLinkAnalytics('a/b', query),
      '/api/analytics/links/a%2Fb?timeZone=Asia%2FKolkata&days=30&interval=day',
    ],
    ['getLink', () => getLink('a/b'), '/api/links/a%2Fb'],
    ['getProfile', () => getProfile(), '/api/profile'],
    ['getPublicProfile', () => getPublicProfile('a/b?c'), '/api/profiles/a%2Fb%3Fc'],
    ['getAnalysis', () => getAnalysis('a/b'), '/api/links/a%2Fb/analysis'],
  ])('%s sends a GET to the right URL', async (_name, call, url) => {
    const fetchMock = stubFetch(() => Response.json({}))
    await call()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(url)
    expect(fetchMock.mock.calls[0][1]?.method ?? 'GET').toBe('GET')
  })

  it.each([
    ['register', () => register(credentials), '/api/auth/register', credentials],
    ['login', () => login(credentials), '/api/auth/login', credentials],
    ['createLink', () => createLink({ url: 'https://example.com' }), '/api/links', { url: 'https://example.com' }],
  ])('%s POSTs its input as JSON', async (_name, call, url, body) => {
    const fetchMock = stubFetch(() => Response.json({}))
    await call()
    const [sentUrl, init] = fetchMock.mock.calls[0]
    expect(sentUrl).toBe(url)
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(init?.body))).toEqual(body)
  })

  it('saveProfile PUTs its input as JSON', async () => {
    const profile = { username: 'alice', displayName: 'Alice', bio: null, isPublic: true }
    const input = { ...profile, bio: 'New', basedOn: { userId: 'u1', profile } }
    const fetchMock = stubFetch(() => Response.json({}))
    await saveProfile(input)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/profile')
    expect(init?.method).toBe('PUT')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(init?.body))).toEqual(input)
  })

  it.each(['My blog', null])('setProfileTitle PATCHes only the title: %j', async (title) => {
    const fetchMock = stubFetch(() => Response.json({}))
    await setProfileTitle('a/b', title)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/links/a%2Fb')
    expect(init?.method).toBe('PATCH')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(init?.body))).toEqual({ profileTitle: title })
  })

  it('requestAnalysis sends a POST without a body', async () => {
    const fetchMock = stubFetch(() => Response.json({}))
    await requestAnalysis('a/b')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/links/a%2Fb/analysis')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBeUndefined()
  })
})

describe('responses', () => {
  it('returns the JSON body on success', async () => {
    stubFetch(() => Response.json({ user }))
    expect(await getMe()).toEqual({ user })
  })

  it('accepts a 204 with no body', async () => {
    const fetchMock = stubFetch(() => new Response(null, { status: 204 }))
    expect(await logout()).toBeUndefined()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/logout')
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST')
  })

  it('keeps the message and issues of a 400', async () => {
    const issues = [{ path: 'url', message: 'Enter a valid URL' }]
    stubFetch(() => Response.json({ error: 'Invalid request body', issues }, { status: 400 }))
    const error = await apiErrorOf(createLink({ url: 'nope' }))
    expect(error).toMatchObject({ status: 400, message: 'Invalid request body', issues, retryAfterSeconds: null })
  })

  it.each([429, 503])('reads Retry-After from a %i', async (status) => {
    stubFetch(() => Response.json({ error: 'Wait' }, { status, headers: { 'Retry-After': '42' } }))
    expect(await apiErrorOf(getAccountAnalytics(query))).toMatchObject({
      status,
      message: 'Wait',
      issues: [],
      retryAfterSeconds: 42,
    })
  })

  it('gives a general message when an error body is not JSON', async () => {
    stubFetch(() => new Response('<h1>Bad gateway</h1>', { status: 502 }))
    expect(await apiErrorOf(getMe())).toMatchObject({
      status: 502,
      message: 'Something went wrong. Please try again.',
    })
  })

  it('treats a success that is not JSON as an error', async () => {
    stubFetch(() => new Response('<!doctype html>'))
    expect(await apiErrorOf(getMe())).toMatchObject({ message: 'Something went wrong. Please try again.' })
  })

  it('reports a network failure with status 0', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    expect(await apiErrorOf(getMe())).toMatchObject({
      status: 0,
      message: 'Could not reach the server. Please try again.',
    })
  })
})

describe('aborting', () => {
  it('passes the signal to fetch, and an abort is not an ApiError', async () => {
    const controller = new AbortController()
    const aborted = new DOMException('Aborted', 'AbortError')
    const fetchMock = stubFetch(() => {
      controller.abort()
      return Promise.reject(aborted)
    })
    await expect(getMe(controller.signal)).rejects.toBe(aborted)
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal)
  })

  it('is not an ApiError when the abort comes while the body is being read', async () => {
    const controller = new AbortController()
    const aborted = new DOMException('Aborted', 'AbortError')
    const response = Response.json({ user })
    vi.spyOn(response, 'json').mockImplementation(() => {
      controller.abort()
      return Promise.reject(aborted)
    })
    stubFetch(() => response)
    await expect(getMe(controller.signal)).rejects.toBe(aborted)
  })
})

describe('the 401 callback', () => {
  const unauthorized = () => Response.json({ error: 'Authentication required' }, { status: 401 })

  it('runs once when any other request gets a 401, which still fails', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    stubFetch(unauthorized)
    expect((await apiErrorOf(listLinks(null))).status).toBe(401)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('does not run for a failed login', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    stubFetch(unauthorized)
    expect((await apiErrorOf(login(credentials))).status).toBe(401)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('does not run for other errors', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    stubFetch(() => Response.json({ error: 'Internal server error' }, { status: 500 }))
    expect((await apiErrorOf(getMe())).status).toBe(500)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })
})
