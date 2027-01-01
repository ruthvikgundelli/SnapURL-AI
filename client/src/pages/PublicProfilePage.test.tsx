import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { BrowserRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicProfile } from '../api.ts'
import App from '../App.tsx'
import { SessionProvider } from '../auth/SessionProvider.tsx'

const GENERIC = 'Something went wrong. Please try again.'
const NO_RESPONSE = 'Could not reach the server. Please try again.'
const TOO_MANY = 'Too many requests, please try again later'
// What a server must never send, but might.
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/profiles/profile-service.ts:42'

const blog = { title: 'My blog', shortUrl: 'https://snap.example/blog', destination: 'example.com' }
const shop = { title: 'Shop', shortUrl: 'https://snap.example/shop', destination: 'shop.example:8443' }
const alice: PublicProfile = { username: 'alice', displayName: 'Alice', bio: 'I write.', links: [blog, shop] }
const bob: PublicProfile = { username: 'bob', displayName: 'Bob', bio: null, links: [] }

type Answer = () => Response | Promise<Response>
const user = { id: 'u1', email: 'owner@example.com', name: 'Private Name', createdAt: '2026-12-01T00:00:00.000Z' }
const loggedIn = () => Response.json({ user })
const loggedOut = () => Response.json({ error: 'Authentication required' }, { status: 401 })
const ok = (profile: object): Answer => () => Response.json(profile)
const failure = (status: number, error: string, retryAfter?: string): Answer => () =>
  Response.json({ error }, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
const notFound = failure(404, 'Profile not found')
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const noAnswer = () => new Promise<Response>(() => {})

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response | Promise<Response>) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  return { answer: () => response, send: (answer: Answer) => act(async () => send(answer())) }
}

// Like the real fetch, it rejects when the request is aborted, unless `ignoreAbort`: an answer
// can already be on its way then. StrictMode starts the first request twice and aborts the first one.
function open(path: string, answer: Answer, { me = loggedOut, ignoreAbort = false }: { me?: Answer; ignoreAbort?: boolean } = {}) {
  const api = { answer }
  const fetchMock = vi.fn(
    (url: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        if (!ignoreAbort) init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
        Promise.resolve((url === '/api/auth/me' ? me : api.answer)()).then(resolve, reject)
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  window.history.replaceState(null, '', path)
  const { unmount } = render(
    <StrictMode>
      <BrowserRouter>
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
    </StrictMode>,
  )
  const calls = () => fetchMock.mock.calls.filter(([url]) => url !== '/api/auth/me')
  return { api, calls, unmount }
}

// As if the visitor edited the address, or used Back or Forward.
const goTo = (path: string) =>
  act(async () => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })

const main = () => within(screen.getByRole('main'))
const findHeading = (name: string) => screen.findByRole('heading', { level: 1, name })
const retryButton = () => screen.findByRole('button', { name: 'Retry' })
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
const robots = () => [...document.head.querySelectorAll<HTMLMetaElement>('meta[name="robots"]')].map(({ content }) => content)

describe('a public profile', () => {
  it('shows the name, username, bio and links in the order the server sent', async () => {
    const { calls } = open('/u/alice', ok(alice))

    await findHeading('Alice')
    expect(main().getByText('@alice')).toBeTruthy()
    expect(main().getByText('I write.')).toBeTruthy()
    const rows = within(main().getByRole('list', { name: 'Links' })).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual(['My blogexample.com', 'Shopshop.example:8443'])
    expect(new Set(calls().map(([url]) => url))).toEqual(new Set(['/api/profiles/alice']))
  })

  it('opens links in the same tab, without endorsing them, and lets the owner see where clicks came from', async () => {
    open('/u/alice', ok(alice))

    const link = await screen.findByRole('link', { name: 'My blog' })
    expect(link.getAttribute('href')).toBe('https://snap.example/blog')
    expect(link.getAttribute('target')).toBeNull()
    expect(link.getAttribute('rel')).toBe('nofollow ugc') // no noreferrer
  })

  it('leaves out a destination the server could not read', async () => {
    open('/u/alice', ok({ ...alice, links: [{ ...blog, destination: null }] }))

    const row = await screen.findByRole('listitem')
    expect([...row.children].map(({ textContent }) => textContent)).toEqual(['My blog']) // no empty line either
  })

  it('uses the username as the heading when there is no display name, and shows it once', async () => {
    open('/u/alice', ok({ ...alice, displayName: null, bio: null }))

    await findHeading('@alice')
    expect(screen.getAllByText('@alice')).toHaveLength(1)
    expect(document.title).toBe('@alice | SnapURL-AI')
  })

  it('says so when there are no links', async () => {
    open('/u/bob', ok(bob))

    await findHeading('Bob')
    expect(main().getByText('No links here yet.')).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('keeps the line breaks of the bio, and lets long words wrap', async () => {
    open('/u/alice', ok({ ...alice, bio: 'First line\n\nThird line' }))

    await findHeading('Alice')
    const bio = main().getByText((_text, element) => element?.textContent === 'First line\n\nThird line')
    // jsdom has no layout, so this checks the classes; a browser check covers the real wrapping.
    expect(bio.className).toContain('whitespace-pre-line')
    expect(bio.closest('.wrap-anywhere')?.contains(screen.getByRole('heading', { level: 1 }))).toBe(true)
  })

  it('shows HTML and addresses in any text as plain text', async () => {
    const html = '<img src=x onerror=alert(1)><b>bold</b> https://evil.example'
    open('/u/alice', ok({ ...alice, displayName: html, bio: `bio ${html}`, links: [{ ...blog, title: `title ${html}` }] }))

    await findHeading(html)
    expect(main().getByText(`bio ${html}`)).toBeTruthy()
    expect(main().getAllByRole('link').map(({ textContent }) => textContent)).toEqual([`title ${html}`])
    expect(screen.getByRole('main').querySelector('img, b, script')).toBeNull()
  })

  it('shows nothing else the server might send', async () => {
    const extra = { email: 'secret@mail.example', userId: 'secret-id', previousUsernames: ['secret-name'], isPublic: true }
    open('/u/alice', ok({ ...alice, ...extra, links: [{ ...blog, originalUrl: 'https://example.com/?secret=1' }] }))

    await findHeading('Alice')
    expect(document.documentElement.outerHTML).not.toContain('secret')
  })

  it.each([
    ['ALICE', '/api/profiles/ALICE'], // the server accepts any letter case
    ['a%2Fb%3Fc', '/api/profiles/a%2Fb%3Fc'],
  ])('sends the name %s as one part of the address', async (name, url) => {
    const { calls } = open(`/u/${name}`, notFound)

    await findHeading('Profile not found')
    expect(calls().map(([sent]) => sent)).toEqual([url, url]) // StrictMode asks twice
  })
})

describe('who can see it', () => {
  it.each<[string, Answer]>([
    ['logged out', loggedOut],
    ['logged in', loggedIn],
    ['still being checked', noAnswer],
    ['unknown, because the check failed', failure(500, INTERNAL)],
  ])('everyone sees the same when the session is %s', async (_name, me) => {
    open('/u/alice', ok(alice), { me })

    await findHeading('Alice')
    await settle()
    expect(window.location.pathname).toBe('/u/alice')
    expect(screen.getByRole('main').textContent).toBe('Alice@aliceI write.LinksMy blogexample.comShopshop.example:8443')
  })
})

describe('search engines', () => {
  it.each<[string, Answer, string]>([
    ['a profile', ok(alice), 'Alice'],
    ['a missing one', notFound, 'Profile not found'],
    ['an error', networkFailure, NO_RESPONSE],
  ])('are asked not to list %s', async (_name, answer, heading) => {
    open('/u/alice', answer)

    await findHeading(heading)
    expect(robots()).toEqual(['noindex'])
  })

  it('are asked while it loads, but not on the page opened next', async () => {
    open('/u/alice', noAnswer)
    expect(robots()).toEqual(['noindex'])

    await goTo('/login')
    await findHeading('Log in')
    expect(robots()).toEqual([])
  })
})

describe('loading', () => {
  afterEach(() => void vi.useRealTimers())

  it('says so after a moment, in a status region that is already there', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const profile = deferred()
    open('/u/alice', profile.answer)

    const status = main().getByRole('status')
    expect(status.textContent).toBe('')
    act(() => void vi.advanceTimersByTime(250))
    expect(main().getByRole('status')).toBe(status)
    expect(status.textContent).toBe('Loading profile…')
    await profile.send(ok(alice))
    expect(main().queryByRole('status')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Alice' })).toBeTruthy()
  })
})

describe('when it fails', () => {
  it('says the same for every name that is not public, and links home', async () => {
    open('/u/alice', notFound)

    await findHeading('Profile not found')
    expect(screen.getByRole('main').textContent).toBe('Profile not foundGo to the home page')
    expect(main().getByRole('link').getAttribute('href')).toBe('/')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it.each<[string, Answer, string]>([
    ['a 429', failure(429, TOO_MANY, '37'), `${TOO_MANY}. Try again in about 37 seconds.`],
    ['a 500, without its details', failure(500, INTERNAL), GENERIC],
    ['no connection', networkFailure, NO_RESPONSE],
    ['a reply that is not JSON', () => new Response('<h1>Bad gateway</h1>', { status: 502 }), GENERIC],
  ])('announces %s and offers Retry, which shows the profile', async (_name, answer, message) => {
    const { api, calls } = open('/u/alice', answer)

    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.getByRole('main').textContent).toBe(`${message}Retry`)
    const before = calls().length
    await settle()
    expect(calls()).toHaveLength(before) // no automatic retry
    api.answer = ok(alice)
    fireEvent.click(await retryButton())
    await findHeading('Alice')
    expect(calls()).toHaveLength(before + 1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('removes the error and Retry while it loads again', async () => {
    const { api } = open('/u/alice', networkFailure)
    const retry = await retryButton()
    api.answer = noAnswer
    fireEvent.click(retry)

    expect(screen.queryByText(NO_RESPONSE)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(await screen.findByText('Loading profile…')).toBeTruthy()
  })

  it('outlines Retry clearly', async () => {
    open('/u/alice', networkFailure)

    expect((await retryButton()).className.split(' ')).toEqual(
      expect.arrayContaining(['focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-blue-500']),
    )
  })
})

describe('focus', () => {
  it.each<[string, Answer, string]>([
    ['a profile', ok(alice), 'Alice'],
    ['a missing one', notFound, 'Profile not found'],
    ['an error', networkFailure, NO_RESPONSE],
  ])('stays put when %s is the first page', async (_name, answer, heading) => {
    open('/u/alice', answer)
    await findHeading(heading)
    await settle()

    expect(document.activeElement).toBe(document.body)
  })

  it.each<[string, Answer, string]>([
    ['the profile', ok(alice), 'Alice'],
    ['"Profile not found"', notFound, 'Profile not found'],
    ['the next error, which is then no alert', failure(500, INTERNAL), GENERIC],
  ])('moves to %s after Retry', async (_name, answer, heading) => {
    const { api } = open('/u/alice', networkFailure)
    const retry = await retryButton()
    api.answer = answer
    retry.focus()
    fireEvent.click(retry)

    const shown = await findHeading(heading)
    await waitFor(() => expect(document.activeElement).toBe(shown))
    expect(screen.queryByRole('alert')).toBeNull() // the focus reads it out
  })

  // Retry has gone by then, so the browser has no focused control until the visitor chooses one.
  async function retryAndMoveTo(find: () => HTMLElement) {
    const { api } = open('/u/alice', networkFailure)
    const retry = await retryButton()
    const next = deferred()
    api.answer = next.answer
    act(() => retry.focus())
    fireEvent.click(retry)
    expect(document.activeElement).toBe(document.body)
    act(() => find().focus())
    return { api, next }
  }
  const registerLink = () => screen.getByRole('link', { name: 'Register' })

  it.each<[string, Answer, string, number]>([
    ['the profile', ok(alice), 'Alice', 0],
    ['"Profile not found"', notFound, 'Profile not found', 0],
    ['the next error, which is then an alert', failure(500, INTERNAL), GENERIC, 1],
  ])('stays on a control the visitor chose during Retry, when it brings %s', async (_name, answer, heading, alerts) => {
    const { next } = await retryAndMoveTo(registerLink)
    await next.send(answer)

    await findHeading(heading)
    await settle()
    expect(document.activeElement).toBe(registerLink())
    expect(screen.queryAllByRole('alert').map(({ textContent }) => textContent)).toEqual(alerts ? [heading] : [])
  })

  it('moves to the heading when only the page itself was clicked during Retry, as a double click does', async () => {
    const { next } = await retryAndMoveTo(() => screen.getByRole('main'))
    await next.send(failure(500, INTERNAL))

    const shown = await findHeading(GENERIC)
    await waitFor(() => expect(document.activeElement).toBe(shown))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('decides again for every Retry', async () => {
    const { api, next } = await retryAndMoveTo(registerLink)
    await next.send(networkFailure)
    await screen.findByRole('alert')
    api.answer = failure(500, INTERNAL)
    const retry = await retryButton()
    act(() => retry.focus())
    fireEvent.click(retry)

    const shown = await findHeading(GENERIC)
    await waitFor(() => expect(document.activeElement).toBe(shown))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('moves to the heading when the visitor comes from another page', async () => {
    open('/login', ok(alice))
    await findHeading('Log in')
    act(() => registerLink().focus()) // like a clicked link, which keeps the focus
    await goTo('/u/alice')

    const shown = await findHeading('Alice')
    await waitFor(() => expect(document.activeElement).toBe(shown))
  })
})

describe('another username', () => {
  it('shows nothing of the old profile while the new one loads, or when it is missing', async () => {
    const { api } = open('/u/alice', ok(alice))
    await findHeading('Alice')
    const next = deferred()
    api.answer = next.answer
    await goTo('/u/bob')

    expect(screen.getByRole('main').textContent).toBe('')
    expect(document.title).not.toContain('Alice')
    await next.send(notFound)
    expect(screen.getByRole('main').textContent).toBe('Profile not foundGo to the home page')
  })

  it.each([
    ['a fetch that stops at once', false],
    ['an answer that still arrives', true],
  ])('cancels the old request, with %s', async (_name, ignoreAbort) => {
    const slow = deferred()
    const { api, calls } = open('/u/alice', slow.answer, { ignoreAbort })
    api.answer = ok(bob)
    await goTo('/u/bob')
    await findHeading('Bob')
    await slow.send(ok(alice))

    const old = calls().filter(([url]) => url === '/api/profiles/alice')
    expect(old.map(([, init]) => init?.signal?.aborted)).toEqual([true, true])
    expect(screen.getByRole('main').textContent).toBe('Bob@bobLinksNo links here yet.')
    expect(document.title).toBe('Bob (@bob) | SnapURL-AI')
  })

  it.each<[string, Answer]>([
    ['profile', ok({ ...alice, displayName: 'Old answer' })],
    ['failure', networkFailure],
  ])('ignores the %s of a request it has already replaced', async (_name, late) => {
    const first = deferred()
    const answers = [first.answer, ok(alice)] // StrictMode replaces the first request
    open('/u/alice', () => answers.shift()!(), { ignoreAbort: true })
    await findHeading('Alice')
    await first.send(late)

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Alice')
  })

  it('cancels the request when the visitor leaves', async () => {
    const { calls } = open('/u/alice', noAnswer)
    await goTo('/login')
    await findHeading('Log in')

    expect(calls().map(([, init]) => init?.signal?.aborted)).toEqual([true, true])
  })
})
