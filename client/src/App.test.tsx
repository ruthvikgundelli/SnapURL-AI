import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { listLinks, setUnauthorizedHandler } from './api.ts'
import indexHtml from '../index.html?raw'
import App from './App.tsx'
import { PageHeading, PageHeadings } from './PageHeading.tsx'
import { RequireSession } from './auth/RequireSession.tsx'
import { SessionProvider } from './auth/SessionProvider.tsx'
import { useSession } from './auth/session-context.ts'

// Records calls to api.ts but still runs the real code.
vi.mock('./api.ts', { spy: true })

const user = { id: 'u1', email: 'a@example.com', name: null, createdAt: '2026-12-01T00:00:00.000Z' }

const healthy = () => Response.json({ status: 'ok' })
const loggedIn = () => Response.json({ user })
const loggedOut = () => Response.json({ error: 'Authentication required' }, { status: 401 })
const serverError = () => Response.json({ error: 'Internal server error' }, { status: 500 })
const badGateway = () => new Response('<h1>Bad gateway</h1>', { status: 502 })
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const noAnswer = () => new Promise<Response>(() => {})

type Answer = () => Response | Promise<Response>

// Answers by URL and, like the real fetch, rejects when the request is aborted.
function stubApi(answers: Record<string, Answer>) {
  const fetchMock = vi.fn(
    (url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal
        signal?.addEventListener('abort', () => reject(signal.reason))
        Promise.resolve(answers[url]()).then(resolve, reject)
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  return { answer: () => response, send: (value: Response) => act(async () => send(value)) }
}

// lazy() keeps its first result. Load these pages before any test resets the modules, or they would
// get a second copy of PageHeading that doesn't share its context with App.
beforeAll(async () => {
  for (const [path, title] of [['/dashboard', 'Dashboard'], ['/links/a/analytics', 'Link analytics']]) {
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/auth/me' ? Promise.resolve(loggedIn()) : noAnswer())))
    render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>,
    )
    await screen.findByRole('heading', { level: 1, name: title }, { timeout: 3000 })
    cleanup()
  }
})

describe('public pages', () => {
  const renderApp = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>,
    )

  it('goes from "Checking API…" to "API online" when the health check succeeds', async () => {
    stubApi({ '/api/health': healthy, '/api/auth/me': loggedOut })
    renderApp('/')

    expect(screen.getByRole('status').textContent).toBe('Checking API…')
    expect(await screen.findByText('API online')).toBeTruthy()
  })

  it('shows "API unreachable" when the health check fails', async () => {
    stubApi({ '/api/health': networkFailure, '/api/auth/me': networkFailure })
    renderApp('/')

    expect(await screen.findByText('API unreachable')).toBeTruthy()
  })

  it('keeps the landing page usable when the session check fails', async () => {
    const fetchMock = stubApi({ '/api/health': healthy, '/api/auth/me': serverError })
    renderApp('/')

    expect(await screen.findByText('API online')).toBeTruthy()
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('/api/auth/me')
    expect(screen.getByRole('heading', { name: 'SnapURL-AI' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows "Page not found" for an unknown address, with a link home', async () => {
    stubApi({ '/api/health': healthy, '/api/auth/me': loggedOut })
    renderApp('/nope')

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('main')).getByRole('link'))
    expect(await screen.findByText('API online')).toBeTruthy()
  })
})

describe('RequireSession', () => {
  // The real private and login pages come in later steps, so these stand in for them.
  function PrivatePage({ onRender }: { onRender: () => void }) {
    const [failed, setFailed] = useState(false)
    onRender()
    return (
      <>
        <h1>Private page</h1>
        <button onClick={() => listLinks(null).catch(() => setFailed(true))}>Load links</button>
        {failed && <p>Loading links failed</p>}
      </>
    )
  }

  function LoginPage() {
    const { pathname, search, state } = useLocation()
    const { setSession } = useSession()
    const navigate = useNavigate()
    const logIn = () => {
      setSession({ status: 'logged-in', user })
      navigate('/links')
    }
    return (
      <>
        <h1>Login page</h1>
        <p>Address: {pathname + search}</p>
        <p>Came from: {state ? state.from.pathname + state.from.search : 'nowhere'}</p>
        <button onClick={logIn}>Log in</button>
        <button onClick={() => navigate(-1)}>Back</button>
      </>
    )
  }

  function renderGuarded(path = '/links') {
    const onPrivateRender = vi.fn()
    const view = render(
      <MemoryRouter initialEntries={['/', path]}>
        <SessionProvider>
          <Routes>
            <Route index element={<h1>Home page</h1>} />
            <Route element={<RequireSession />}>
              <Route path="/links" element={<PrivatePage onRender={onPrivateRender} />} />
            </Route>
            <Route path="/login" element={<LoginPage />} />
          </Routes>
        </SessionProvider>
      </MemoryRouter>,
    )
    return { ...view, onPrivateRender }
  }

  const findPage = (name: string) => screen.findByRole('heading', { name })
  const isShown = (name: string) => screen.queryByRole('heading', { name }) !== null

  it('sends a logged-out visitor to login and remembers the page, but not in the URL', async () => {
    stubApi({ '/api/auth/me': loggedOut })
    const { onPrivateRender } = renderGuarded('/links?x=1')

    await findPage('Login page')
    expect(screen.getByText('Address: /login')).toBeTruthy()
    expect(screen.getByText('Came from: /links?x=1')).toBeTruthy()
    expect(onPrivateRender).not.toHaveBeenCalled()
  })

  it('lets Back leave the login page instead of looping', async () => {
    stubApi({ '/api/auth/me': loggedOut })
    renderGuarded()

    await findPage('Login page')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await findPage('Home page')).toBeTruthy()
  })

  it('shows the private page to a logged-in user', async () => {
    stubApi({ '/api/auth/me': loggedIn })
    renderGuarded()

    expect(await findPage('Private page')).toBeTruthy()
  })

  it('shows only a loading message until the session is known', () => {
    stubApi({ '/api/auth/me': noAnswer })
    const { onPrivateRender } = renderGuarded()

    expect(screen.getByRole('status').textContent).toBe('Checking your session…')
    expect(onPrivateRender).not.toHaveBeenCalled()
    expect(isShown('Login page')).toBe(false)
  })

  it.each([
    ['a server error', serverError],
    ['a network failure', networkFailure],
    ['a reply that is not JSON', badGateway],
  ])('shows an error with Retry, not login, after %s', async (_name, answer) => {
    stubApi({ '/api/auth/me': answer })
    const { onPrivateRender } = renderGuarded()

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(isShown('Login page')).toBe(false)
    expect(onPrivateRender).not.toHaveBeenCalled()
  })

  it.each([
    ['the private page when it succeeds', loggedIn, 'Private page'],
    ['login when the visitor is logged out', loggedOut, 'Login page'],
  ])('Retry shows loading, then %s', async (_name, secondReply, page) => {
    const second = deferred()
    const answers = [serverError, second.answer]
    stubApi({ '/api/auth/me': () => answers.shift()!() })
    renderGuarded()

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(screen.getByRole('status').textContent).toBe('Checking your session…')
    expect(screen.queryByRole('alert')).toBeNull()

    await second.send(secondReply())
    expect(isShown(page)).toBe(true)
  })

  it('ignores the request that StrictMode aborts', async () => {
    const second = deferred()
    const answers = [noAnswer, second.answer]
    const fetchMock = stubApi({ '/api/auth/me': () => answers.shift()!() })
    render(
      <StrictMode>
        <MemoryRouter>
          <SessionProvider>
            <Routes>
              <Route element={<RequireSession />}>
                <Route index element={<h1>Private page</h1>} />
              </Route>
            </Routes>
          </SessionProvider>
        </MemoryRouter>
      </StrictMode>,
    )
    await act(async () => {}) // lets the aborted request finish failing

    expect(fetchMock.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, false])
    expect(screen.getByRole('status').textContent).toBe('Checking your session…')
    await second.send(loggedIn())
    expect(isShown('Private page')).toBe(true)
  })

  it('goes to login and remembers the page when a later request gets 401', async () => {
    stubApi({ '/api/auth/me': loggedIn, '/api/links': loggedOut })
    renderGuarded('/links?x=1')

    await findPage('Private page')
    fireEvent.click(screen.getByRole('button', { name: 'Load links' }))
    await findPage('Login page')
    expect(screen.getByText('Came from: /links?x=1')).toBeTruthy()
  })

  it('keeps the user logged in when a later request gets 500', async () => {
    stubApi({ '/api/auth/me': loggedIn, '/api/links': serverError })
    renderGuarded()

    await findPage('Private page')
    fireEvent.click(screen.getByRole('button', { name: 'Load links' }))
    await screen.findByText('Loading links failed')
    expect(isShown('Private page')).toBe(true)
  })

  it('opens the private page after setSession records a login', async () => {
    stubApi({ '/api/auth/me': loggedOut })
    renderGuarded()

    await findPage('Login page')
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
    expect(await findPage('Private page')).toBeTruthy()
  })

  it('stops listening for 401 after it unmounts', () => {
    stubApi({ '/api/auth/me': noAnswer })
    const { unmount } = renderGuarded()

    expect(setUnauthorizedHandler).toHaveBeenLastCalledWith(expect.any(Function))
    unmount()
    expect(setUnauthorizedHandler).toHaveBeenLastCalledWith(null)
  })
})

describe('page titles', () => {
  // Start from the titles in the real index.html, because React adds its own without removing them.
  const staticTitles = [...new DOMParser().parseFromString(indexHtml, 'text/html').querySelectorAll('title')]
  beforeEach(() => document.head.append(...staticTitles))
  afterEach(() => staticTitles.forEach((title) => title.remove()))

  const linkMissing = () => Response.json({ error: 'Link not found' }, { status: 404 })

  // `other` answers everything except the session check.
  function renderApp(path: string, me: Answer, other: Answer = noAnswer, Page = App, Provider = SessionProvider) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/auth/me' ? me() : other())))
    render(
      <MemoryRouter initialEntries={[path]}>
        <Provider>
          <Page />
        </Provider>
      </MemoryRouter>,
    )
  }
  // React can hold back the replacement of a loading message for a moment.
  const expectTitle = (title: string) =>
    waitFor(() => {
      expect(document.title).toBe(title)
      expect([...document.head.querySelectorAll('title')].map((element) => element.textContent)).toEqual([title])
    }, { timeout: 3000 })

  it.each<[string, string, Answer, string]>([
    ['the home page', '/', loggedOut, 'Home | SnapURL-AI'],
    ['login', '/login', loggedOut, 'Log in | SnapURL-AI'],
    ['login while the session is checked', '/login', noAnswer, 'Log in | SnapURL-AI'],
    ['registration', '/register', loggedOut, 'Create an account | SnapURL-AI'],
    ['registration while the session is checked', '/register', noAnswer, 'Create an account | SnapURL-AI'],
    ['the dashboard', '/dashboard', loggedIn, 'Dashboard | SnapURL-AI'],
    ['My Links', '/links', loggedIn, 'My Links | SnapURL-AI'],
    ['the profile editor', '/profile', loggedIn, 'Profile | SnapURL-AI'],
    ['link analytics', '/links/l1/analytics', loggedIn, 'Link analytics | SnapURL-AI'],
    ['an unknown address', '/nope', loggedOut, 'Page not found | SnapURL-AI'],
    ['a public profile while it loads', '/u/alice', loggedOut, 'Loading profile | SnapURL-AI'],
    ['a private page while the session is checked', '/links', noAnswer, 'Checking your session | SnapURL-AI'],
    ['a private page when the session check fails', '/links', serverError, "Couldn't check your session | SnapURL-AI"],
  ])('names %s', async (_name, path, me, title) => {
    renderApp(path, me)
    await expectTitle(title)
  })

  it.each([
    ['/dashboard', 'Dashboard | SnapURL-AI'],
    ['/links', 'My Links | SnapURL-AI'],
    ['/profile', 'Profile | SnapURL-AI'],
    ['/links/l1/analytics', 'Link analytics | SnapURL-AI'],
  ])('keeps the title of %s when its data fails to load', async (path, title) => {
    renderApp(path, loggedIn, serverError)
    await screen.findByRole('alert')
    await expectTitle(title)
  })

  it('names a link that does not exist', async () => {
    renderApp('/links/l1/analytics', loggedIn, linkMissing)
    await expectTitle('Link not found | SnapURL-AI')
  })

  it.each<[string, Answer, string]>([
    ['a public profile', () => Response.json({ username: 'alice', displayName: 'Alice', bio: null, links: [] }), 'Alice (@alice) | SnapURL-AI'],
    ['a profile that is not public', () => Response.json({ error: 'Profile not found' }, { status: 404 }), 'Profile not found | SnapURL-AI'],
    ['a public profile that fails to load', serverError, "Couldn't load this profile | SnapURL-AI"],
  ])('names %s', async (_name, answer, title) => {
    renderApp('/u/alice', loggedOut, answer)
    await expectTitle(title)
  })

  it('changes when the visitor moves to another page', async () => {
    renderApp('/login', loggedOut)
    await expectTitle('Log in | SnapURL-AI')
    fireEvent.click(await screen.findByRole('link', { name: 'Create an account' }))
    await expectTitle('Create an account | SnapURL-AI')
    fireEvent.click(screen.getByRole('link', { name: 'SnapURL-AI' }))
    await expectTitle('Home | SnapURL-AI')
  })

  describe.each([
    ['/dashboard', './pages/DashboardPage.tsx'],
    ['/links/l1/analytics', './pages/LinkAnalyticsPage.tsx'],
  ])('while %s downloads', (path, file) => {
    afterEach(() => {
      vi.doUnmock(file)
      vi.resetModules()
    })

    it('says it is loading, then that it failed', async () => {
      let failDownload!: () => void
      vi.resetModules()
      vi.doMock(file, () => new Promise((_resolve, reject) => {
        failDownload = () => reject(new TypeError('Failed to fetch dynamically imported module'))
      }))
      // Fresh copies, because lazy() remembers its first result.
      const { default: FreshApp } = await import('./App.tsx')
      const { SessionProvider: FreshProvider } = await import('./auth/SessionProvider.tsx')
      renderApp(path, loggedIn, noAnswer, FreshApp, FreshProvider)

      await screen.findByText('Loading…')
      await waitFor(() => expect(failDownload).toBeTruthy())
      try {
        await expectTitle('Loading | SnapURL-AI')
      } finally {
        failDownload()
      }
      await expectTitle("This page didn't load | SnapURL-AI")
    })
  })
})

describe('focus after navigation', () => {
  const link = {
    id: 'a',
    code: 'code-a',
    shortUrl: 'https://snap.example/a',
    originalUrl: 'https://example.com/a',
    expiresAt: null,
    createdAt: '2026-12-20T12:00:00.000Z',
  }
  const report = {
    range: { timeZone: 'America/New_York', from: '2026-12-25', to: '2026-12-25', interval: 'day' },
    totals: { inRange: 1, allTime: 1 },
    series: [{ date: '2026-12-25', clicks: 1 }],
    referrers: [],
    otherReferrerClicks: 0,
    devices: [],
    browsers: [],
  }

  // Tests may change the returned answers. StrictMode runs effects twice, as in development.
  function open(path: string, me: Answer = loggedIn, Page = App, Provider = SessionProvider) {
    const answers: Record<string, Answer> = {
      '/api/health': healthy,
      '/api/auth/me': me,
      '/api/links': () => Response.json({ links: [link], nextCursor: null }),
      '/api/analytics': () => Response.json({ ...report, topLinks: [{ ...link, clicks: 1 }] }),
      '/api/analytics/links/a': () => Response.json({ ...report, link }),
      '/api/links/a': () => Response.json(link),
      '/api/links/a/analysis': () => Response.json({ enabled: true, analysis: null }),
      '/api/profile': () => Response.json({ userId: user.id, profile: null, profileUrl: null, links: [] }),
      '/api/profiles/alice': () => Response.json({ username: 'alice', displayName: 'Alice', bio: null, links: [] }),
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => answers[url.split('?')[0]]()))
    window.history.replaceState(null, '', path)
    render(
      <StrictMode>
        <BrowserRouter>
          <Provider>
            <Page />
          </Provider>
        </BrowserRouter>
      </StrictMode>,
    )
    return answers
  }

  const findTitle = (name: string) => screen.findByRole('heading', { level: 1, name })
  const inMain = () => within(screen.getByRole('main'))
  const inHeader = () => within(screen.getByRole('banner'))
  const findRowLink = () => inMain().findByRole('link', { name: /analytics/i })
  const expectFocusOn = async (name: string) => {
    const title = await findTitle(name)
    expect(document.activeElement).toBe(title)
  }
  // Long enough for a late focus change to show up.
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
  // A real click focuses the control first; fireEvent.click doesn't.
  function activate(control: HTMLElement) {
    act(() => control.focus())
    expect(document.activeElement).toBe(control)
    fireEvent.click(control)
  }
  const goInHistory = (step: number) =>
    act(async () => {
      const moved = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }))
      window.history.go(step)
      await moved
    })

  it.each([
    ['a header link', '/links', () => inHeader().findByRole('link', { name: 'Dashboard' }), 'Dashboard'],
    ['the Profile link', '/links', () => inHeader().findByRole('link', { name: 'Profile' }), 'Profile'],
    ["a row's Analytics link", '/links', findRowLink, 'Link analytics'],
    ['a top link', '/dashboard', () => inMain().findByRole('link', { name: 'code-a' }), 'Link analytics'],
    ['the link out of "Page not found"', '/nope', () => inMain().findByRole('link'), 'SnapURL-AI'],
  ])('moves to the new heading after %s', async (_name, path, findLink, title) => {
    open(path)
    activate(await findLink())
    await expectFocusOn(title)
  })

  it('moves to the heading after Back and after Forward', async () => {
    open('/links')
    activate(await findRowLink())
    await findTitle('Link analytics')
    act(() => inMain().getByRole('link', { name: 'My Links' }).focus())
    await goInHistory(-1)
    await expectFocusOn('My Links')
    act(() => screen.getByLabelText('URL').focus())
    await goInHistory(1)
    await expectFocusOn('Link analytics')
  })

  it('moves to "Page not found" after Back', async () => {
    open('/nope')
    activate(await inMain().findByRole('link'))
    await findTitle('SnapURL-AI')
    await goInHistory(-1)
    await expectFocusOn('Page not found')
  })

  it('moves to the name on a public profile after Back', async () => {
    open('/u/alice', loggedOut)
    await findTitle('Alice')
    activate(inHeader().getByRole('link', { name: 'SnapURL-AI' }))
    await expectFocusOn('SnapURL-AI')
    await goInHistory(-1)
    await expectFocusOn('Alice')
  })

  it('moves to the login heading when the session has ended', async () => {
    const answers = open('/links')
    await findRowLink()
    answers['/api/analytics'] = loggedOut
    activate(inHeader().getByRole('link', { name: 'Dashboard' }))
    await expectFocusOn('Log in')
  })

  it.each<[string, Answer, string]>([
    ['/', loggedIn, 'SnapURL-AI'],
    ['/login', loggedOut, 'Log in'],
    ['/register', loggedOut, 'Create an account'],
    ['/dashboard', loggedIn, 'Dashboard'],
    ['/links', loggedIn, 'My Links'],
    ['/profile', loggedIn, 'Profile'],
    ['/links/a/analytics', loggedIn, 'Link analytics'],
    ['/nope', loggedIn, 'Page not found'],
    ['/links', loggedOut, 'Log in'], // redirected
    ['/login', loggedIn, 'Dashboard'], // redirected
  ])('stays put when %s is the first page', async (path, me, title) => {
    open(path, me)
    await findTitle(title)
    await settle()
    expect(document.activeElement).toBe(document.body)
  })

  it.each<[string, string, Answer, string]>([
    ['the page, after a success', '/links', loggedIn, 'My Links'],
    ['the page, after a success', '/dashboard', loggedIn, 'Dashboard'],
    ['login, when logged out', '/links', loggedOut, 'Log in'],
    ['the error, after another failure', '/links', serverError, "We couldn't check whether you're logged in."],
  ])('moves to %s (%s), when the session check is retried', async (_name, path, answer, title) => {
    const answers = open(path, serverError)
    const retry = await screen.findByRole('button', { name: 'Retry' })
    await settle()
    expect(document.activeElement).toBe(document.body) // the first failure doesn't move focus
    const next = deferred()
    answers['/api/auth/me'] = next.answer
    activate(retry)
    expect(screen.getByText('Checking your session…')).toBeTruthy()
    expect(document.activeElement).toBe(document.body) // Retry is gone and there is no heading yet
    await next.send(await answer())
    await expectFocusOn(title)
  })

  describe('the skip link', () => {
    const skipLink = () => screen.getByRole('link', { name: 'Skip to main content' })

    it.each<[string, Answer, string]>([
      ['/links', loggedIn, 'My Links'],
      ['/login', loggedOut, 'Log in'],
    ])('comes first on %s and moves to the main content', async (path, me, title) => {
      open(path, me)
      await findTitle(title)
      expect(document.querySelector('a, button, input, select, [tabindex]')).toBe(skipLink())
      activate(skipLink())
      await settle()
      expect(document.activeElement).toBe(screen.getByRole('main'))
    })

    it('keeps the address, the history and the page to return to after login', async () => {
      open('/links', loggedOut)
      await findTitle('Log in')
      const before = { url: window.location.href, length: window.history.length, state: window.history.state }
      expect(before.state.usr.from.pathname).toBe('/links')
      activate(skipLink())
      await settle()
      expect({ url: window.location.href, length: window.history.length, state: window.history.state }).toEqual(before)
    })
  })

  // Measured in Chrome: the browser's own outline was under 3:1 against these dark buttons.
  const outline = ['focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-blue-500']
  const expectOutline = (button: HTMLElement) =>
    expect(button.className.split(' ')).toEqual(expect.arrayContaining(outline))

  it.each<[string, string, Answer]>([
    ['Log in', '/login', loggedOut],
    ['Create account', '/register', loggedOut],
    ['Create link', '/links', loggedIn],
    ['Save', '/profile', loggedIn],
    ['Refresh', '/dashboard', loggedIn],
    ['Retry', '/links', serverError], // the session check
  ])('outlines %s on %s clearly', async (name, path, me) => {
    open(path, me)
    expectOutline(await inMain().findByRole('button', { name }))
  })

  describe('when the session check fails', () => {
    const message = "We couldn't check whether you're logged in."
    // Focusing the heading reads it out, so an alert as well would say it twice.
    const expectOnlyFocus = async () => {
      await expectFocusOn(message)
      await settle()
      expect(screen.queryByRole('alert')).toBeNull()
    }

    it('announces the first failure with a lasting alert, without moving focus', async () => {
      open('/links', serverError)
      const alert = await screen.findByRole('alert')
      await settle()
      expect(screen.getByRole('alert')).toBe(alert)
      expect(within(alert).getByRole('heading', { level: 1, name: message })).toBeTruthy()
      expect(document.activeElement).toBe(document.body)
    })

    it('announces every repeated failure only by moving focus', async () => {
      open('/links', serverError)
      for (let attempt = 0; attempt < 2; attempt++) {
        const failed = await findTitle(message)
        activate(screen.getByRole('button', { name: 'Retry' }))
        await waitFor(() => expect(failed.isConnected).toBe(false))
        await expectOnlyFocus()
      }
    })

    it('announces it only by moving focus after Back', async () => {
      open('/links', serverError)
      await findTitle(message)
      activate(inHeader().getByRole('link', { name: 'Log in' }))
      await expectFocusOn('Log in')
      await goInHistory(-1)
      await expectOnlyFocus()
    })
  })

  it('stays on a link to the current page', async () => {
    open('/links')
    await findRowLink()
    const current = inHeader().getByRole('link', { name: 'My Links' })
    activate(current)
    await settle()
    expect(document.activeElement).toBe(current)
  })

  it('stays on Period and Refresh while they load new numbers', async () => {
    open('/links')
    activate(await findRowLink())
    await inMain().findByText('All-time clicks')
    const period = inMain().getByRole('combobox', { name: 'Period' })
    act(() => period.focus())
    fireEvent.change(period, { target: { value: '7' } })
    await settle()
    expect(document.activeElement).toBe(period)
    const refresh = inMain().getByRole('button', { name: 'Refresh' })
    activate(refresh)
    await settle()
    expect(document.activeElement).toBe(refresh)
  })

  it('moves to a heading that React reuses for another page', () => {
    function Shared() {
      const { pathname } = useLocation()
      return (
        <>
          <PageHeading>{pathname}</PageHeading>
          <Link to="/b">Next</Link>
        </>
      )
    }
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/a']}>
          <PageHeadings>
            <Routes>
              <Route path="/a" element={<Shared />} />
              <Route path="/b" element={<Shared />} />
            </Routes>
          </PageHeadings>
        </MemoryRouter>
      </StrictMode>,
    )
    const title = screen.getByRole('heading', { name: '/a' })
    expect(document.activeElement).toBe(document.body)
    activate(screen.getByRole('link', { name: 'Next' }))
    expect(screen.getByRole('heading', { name: '/b' })).toBe(title) // really reused
    expect(document.activeElement).toBe(title)
  })

  describe('when the page cannot be downloaded', () => {
    afterEach(() => {
      vi.doUnmock('./pages/DashboardPage.tsx')
      vi.resetModules()
    })

    async function openWithoutDashboard(path: string) {
      vi.resetModules()
      vi.doMock('./pages/DashboardPage.tsx', () => {
        throw new TypeError('Failed to fetch dynamically imported module')
      })
      // Fresh copies, because lazy() remembers its first result.
      const { default: FreshApp } = await import('./App.tsx')
      const { SessionProvider: FreshProvider } = await import('./auth/SessionProvider.tsx')
      open(path, loggedIn, FreshApp, FreshProvider)
    }
    // React can hold back the replacement of a loading message for a moment.
    const findLoadError = () =>
      screen.findByRole('heading', { level: 1, name: "This page didn't load" }, { timeout: 3000 })

    it('stays put on the first page', async () => {
      await openWithoutDashboard('/dashboard')
      const title = await findLoadError()
      await settle()
      expect(document.activeElement).toBe(document.body)
      expect(screen.getByRole('alert').contains(title)).toBe(true)
    })

    it('moves to the error heading after a header link', async () => {
      await openWithoutDashboard('/links')
      activate(await inHeader().findByRole('link', { name: 'Dashboard' }))
      const title = await findLoadError()
      expect(document.activeElement).toBe(title)
      // Focusing the heading reads it out, so an alert as well would say it twice.
      await settle()
      expect(screen.queryByRole('alert')).toBeNull()
      expectOutline(inMain().getByRole('button', { name: 'Reload page' }))
    })
  })
})

it('ignores an earlier session check that succeeds after a newer one has finished', async () => {
  let finishBody!: (body: unknown) => void
  const body = new Promise((resolve) => (finishBody = resolve))
  const readBody = vi.fn(() => body)
  const earlierReply = () => Object.assign(loggedIn(), { json: readBody })
  const answers = [earlierReply, loggedOut]
  const fetchMock = stubApi({ '/api/auth/me': () => answers.shift()!() })
  const { result } = renderHook(() => useSession(), { wrapper: SessionProvider })
  await waitFor(() => expect(readBody).toHaveBeenCalled()) // too late for the abort to stop it

  act(() => result.current.retry())
  await waitFor(() => expect(result.current.session).toEqual({ status: 'logged-out' }))
  expect(fetchMock.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, false])

  await act(async () => finishBody({ user }))
  expect(result.current.session).toEqual({ status: 'logged-out' })
})

it('useSession explains the problem when used outside SessionProvider', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}) // React may also log the error
  expect(() => renderHook(() => useSession())).toThrow('useSession must be used inside SessionProvider')
})
