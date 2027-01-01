import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, useEffect, type ReactNode } from 'react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { Layout } from '../Layout.tsx'
import { RequireSession } from '../auth/RequireSession.tsx'
import { SessionProvider } from '../auth/SessionProvider.tsx'
import { useSession } from '../auth/session-context.ts'
import { LoginPage } from './LoginPage.tsx'
import { RegisterPage } from './RegisterPage.tsx'

const user = { id: 'u1', email: 'a@example.com', name: null, createdAt: '2026-12-01T00:00:00.000Z' }
const credentials = { email: 'a@example.com', password: 'correct horse' }
const GENERIC = 'Something went wrong. Please try again.'
const LOGOUT_FAILED = "We couldn't log you out. Please try again."
// What a server must never send, but might.
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/auth/service.ts:42'

const loggedIn = () => Response.json({ user })
const loggedOut = () => Response.json({ error: 'Authentication required' }, { status: 401 })
const noContent = () => new Response(null, { status: 204 })
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const noAnswer = () => new Promise<Response>(() => {})
const failure = (status: number, error: string, retryAfter?: string) => () =>
  Response.json({ error }, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
const invalid = (path: string, message: string) => () =>
  Response.json({ error: 'Invalid request body', issues: [{ path, message }] }, { status: 400 })

type Answer = () => Response | Promise<Response>
type Answers = Partial<Record<'analytics' | 'me' | 'login' | 'register' | 'logout', Answer>>

const addresses: Record<string, keyof Answers> = {
  '/api/analytics': 'analytics',
  '/api/auth/me': 'me',
  '/api/auth/login': 'login',
  '/api/auth/register': 'register',
  '/api/auth/logout': 'logout',
}

// Answers by URL and, like the real fetch, rejects when the request is aborted.
// A test can change `answers` while it runs.
function stubApi(answers: Answers) {
  const fetchMock = vi.fn(
    (url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal
        signal?.addEventListener('abort', () => reject(signal.reason))
        Promise.resolve(answers[addresses[url.split('?')[0]]]!()).then(resolve, reject)
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return { answers, requestsTo: (url: string) => fetchMock.mock.calls.filter(([called]) => called === url) }
}

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  return { answer: () => response, send: (value: Response) => act(async () => send(value)) }
}

// Same wrappers as main.tsx. `visited` lists every address React Router showed.
function renderAt(path: string, children: ReactNode) {
  const visited: string[] = []
  function Visits() {
    const { pathname } = useLocation()
    useEffect(() => {
      visited.push(pathname)
    }, [pathname])
    return null
  }
  window.history.replaceState(null, '', path)
  render(
    <StrictMode>
      <BrowserRouter>
        <SessionProvider>
          <Visits />
          {children}
        </SessionProvider>
      </BrowserRouter>
    </StrictMode>,
  )
  return visited
}

const renderApp = (path: string) => renderAt(path, <App />)

// Stand-ins for the home and private pages, so these tests don't depend on them.
const renderPages = (path: string, extra?: ReactNode) =>
  renderAt(
    path,
    <>
      {extra}
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<h1>Home page</h1>} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route element={<RequireSession />}>
            <Route path="/links" element={<h1>Private page</h1>} />
            <Route path="/dashboard" element={<h1>Dashboard page</h1>} />
          </Route>
        </Route>
      </Routes>
    </>,
  )

const address = () => window.location.pathname + window.location.search + window.location.hash
const main = () => within(screen.getByRole('main'))
const header = () => within(screen.getByRole('banner'))
const email = () => screen.getByLabelText<HTMLInputElement>('Email')
const password = () => screen.getByLabelText<HTMLInputElement>('Password')
const submitButton = () => main().getByRole<HTMLButtonElement>('button')
const findLogout = () => header().findByRole<HTMLButtonElement>('button', { name: 'Log out on all devices' })
const isLoggedIn = () => header().queryByRole('button') !== null

async function submit(input = credentials) {
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: input.email } })
  fireEvent.change(password(), { target: { value: input.password } })
  fireEvent.click(submitButton())
}

function expectEmailKeptAndPasswordCleared() {
  expect(email().value).toBe(credentials.email)
  expect(password().value).toBe('')
}

function expectReadyToRetry() {
  expectEmailKeptAndPasswordCleared()
  expect(document.activeElement).toBe(password())
}

const forms = [
  { name: 'login', path: '/login', url: '/api/auth/login', sending: 'Logging in…' },
  { name: 'register', path: '/register', url: '/api/auth/register', sending: 'Creating account…' },
] as const

describe.each(forms)('$name form', ({ name, path, url, sending }) => {
  it('sends the email and password once, then shows the dashboard logged in', async () => {
    const { requestsTo } = stubApi({ analytics: noAnswer, me: loggedOut, [name]: loggedIn })
    renderApp(path)
    await submit()

    expect(await findLogout()).toBeTruthy()
    expect(address()).toBe('/dashboard')
    expect(requestsTo(url)).toHaveLength(1)
    const init = requestsTo(url)[0][1]
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual(credentials)
  })

  it('goes straight to the dashboard when already logged in, without showing the form', async () => {
    const me = deferred()
    stubApi({ analytics: noAnswer, me: me.answer })
    renderApp(path)

    expect(screen.getByText('Checking your session…')).toBeTruthy()
    expect(screen.queryByLabelText('Email')).toBeNull()
    await me.send(loggedIn())
    expect(await findLogout()).toBeTruthy()
    expect(address()).toBe('/dashboard')
    expect(screen.queryByLabelText('Email')).toBeNull()
  })

  it('still works when the session check failed', async () => {
    stubApi({ me: failure(500, 'Internal server error'), [name]: loggedIn })
    renderPages(path)
    await submit()

    expect(await findLogout()).toBeTruthy()
  })

  it('sends spaces around the password unchanged', async () => {
    const { requestsTo } = stubApi({ me: loggedOut, [name]: loggedIn })
    renderPages(path)
    await submit({ ...credentials, password: '  spaced out  ' })

    await findLogout()
    expect(JSON.parse(String(requestsTo(url)[0][1]?.body)).password).toBe('  spaced out  ')
  })

  it.each([
    { field: 'Email', path: 'email', message: 'Invalid email address' },
    { field: 'Password', path: 'password', message: 'Invalid password' },
  ])('shows a 400 about the $path under that field and focuses it', async ({ field, path: issuePath, message }) => {
    stubApi({ me: loggedOut, [name]: invalid(issuePath, message) })
    renderPages(path)
    await submit()

    const error = await screen.findByText(message)
    const input = screen.getByLabelText(field)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(error.id)
    expect(document.activeElement).toBe(input)
    expectEmailKeptAndPasswordCleared()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the general message for a 400 that names no field', async () => {
    stubApi({ me: loggedOut, [name]: invalid('', 'Expected object, received string') })
    renderPages(path)
    await submit()

    expect((await screen.findByRole('alert')).textContent).toBe('Invalid request body')
    expectReadyToRetry()
  })

  it.each([
    { retryAfter: '900', wait: 'about 15 minutes' },
    { retryAfter: '60', wait: 'about 1 minute' },
    { retryAfter: '30', wait: 'about 30 seconds' },
  ])('says how long to wait after a 429 with $retryAfter seconds', async ({ retryAfter, wait }) => {
    stubApi({ me: loggedOut, [name]: failure(429, 'Too many requests, please try again later', retryAfter) })
    renderPages(path)
    await submit()

    expect((await screen.findByRole('alert')).textContent).toBe(
      `Too many requests, please try again later. Try again in ${wait}.`,
    )
    expectReadyToRetry()
  })

  it.each([
    { cause: '403', answer: failure(403, 'Request origin not allowed'), message: 'Request origin not allowed' },
    { cause: '503', answer: failure(503, 'Server is busy, please try again'), message: 'Server is busy, please try again' },
    { cause: 'no connection', answer: networkFailure, message: 'Could not reach the server. Please try again.' },
  ])('shows a safe message after $cause and never retries by itself', async ({ answer, message }) => {
    const { requestsTo } = stubApi({ me: loggedOut, [name]: answer })
    renderPages(path)
    await submit()

    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(submitButton().disabled).toBe(false)
    expectReadyToRetry()
    expect(requestsTo(url)).toHaveLength(1)
  })

  it.each([500, 502, 418])('never shows internal details from a %i', async (status) => {
    stubApi({ me: loggedOut, [name]: failure(status, INTERNAL) })
    renderPages(path)
    await submit()

    expect((await screen.findByRole('alert')).textContent).toBe(GENERIC)
    expect(document.body.textContent).not.toContain('Prisma')
    expectReadyToRetry()
  })

  it('sends one request when submitted twice', async () => {
    const { requestsTo } = stubApi({ me: loggedOut, [name]: noAnswer })
    renderPages(path)
    await submit()

    expect(submitButton().disabled).toBe(true)
    expect(submitButton().textContent).toBe(sending)
    fireEvent.submit(submitButton().form!) // like pressing Enter again
    expect(requestsTo(url)).toHaveLength(1)
  })

  it('clears the old error on the next attempt and can then succeed', async () => {
    const { answers } = stubApi({ me: loggedOut, [name]: failure(503, 'Server is busy, please try again') })
    renderPages(path)
    await submit()
    await screen.findByRole('alert')

    const second = deferred()
    answers[name] = second.answer
    await submit()
    expect(screen.queryByRole('alert')).toBeNull()
    await second.send(loggedIn())
    expect(await findLogout()).toBeTruthy()
  })
})

describe('failed attempts', () => {
  it.each([
    { path: '/login', answers: { login: failure(401, 'Invalid email or password') }, message: 'Invalid email or password' },
    {
      path: '/register',
      answers: { register: failure(409, 'An account with this email already exists') },
      message: 'An account with this email already exists',
    },
  ])('keeps the email and clears the password on $path', async ({ path, answers, message }) => {
    stubApi({ me: loggedOut, ...answers })
    renderPages(path)
    await submit()

    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expectReadyToRetry()
  })
})

describe('field settings', () => {
  it.each([
    { path: '/login', autoComplete: 'current-password', minLength: -1 },
    { path: '/register', autoComplete: 'new-password', minLength: 8 },
  ])('$path helps password managers and never cuts off a password', async ({ path, autoComplete, minLength }) => {
    stubApi({ me: loggedOut })
    renderPages(path)

    expect(await screen.findByLabelText('Email')).toMatchObject({ type: 'email', required: true, autocomplete: 'username' })
    expect(password()).toMatchObject({ type: 'password', required: true, autocomplete: autoComplete, minLength })
    expect(password().maxLength).toBe(-1) // -1 means not set
  })

  it('states the password rule on the register page', async () => {
    stubApi({ me: loggedOut })
    renderPages('/register')

    const hint = await screen.findByText('Use 8 to 128 characters.')
    expect(password().getAttribute('aria-describedby')).toBe(hint.id)
  })
})

describe('returning to the requested page', () => {
  it('goes back to the exact address after login', async () => {
    stubApi({ me: loggedOut, login: loggedIn })
    renderPages('/links?x=1#top')
    await submit()

    expect(await screen.findByRole('heading', { name: 'Private page' })).toBeTruthy()
    expect(address()).toBe('/links?x=1#top')
  })

  it.each(['main', 'banner'])('remembers the address through the Register link in the %s', async (area) => {
    stubApi({ me: loggedOut, register: loggedIn })
    renderPages('/links?x=1#top')
    await screen.findByLabelText('Email')
    fireEvent.click(within(screen.getByRole(area)).getByRole('link', { name: /register|create an account/i }))
    await waitFor(() => expect(address()).toBe('/register'))
    await submit()

    expect(await screen.findByRole('heading', { name: 'Private page' })).toBeTruthy()
    expect(address()).toBe('/links?x=1#top')
  })
})

describe('a login and an older session check', () => {
  it('offers no form until the check answers, so its 401 cannot undo a login', async () => {
    const me = deferred()
    stubApi({ me: me.answer, login: loggedIn })
    renderPages('/login')

    expect(screen.getByText('Checking your session…')).toBeTruthy()
    expect(screen.queryByLabelText('Email')).toBeNull()
    await me.send(loggedOut())
    await submit()
    expect(await findLogout()).toBeTruthy()
    await act(async () => {}) // let any leftover work finish
    expect(isLoggedIn()).toBe(true)
  })

  it('stays logged in when a cancelled check delivers its 401 after the login', async () => {
    function CheckAgain() {
      return <button onClick={useSession().retry}>Check again</button>
    }
    // The 401 has arrived, but its body is still on the way.
    let finishBody!: (body: unknown) => void
    const body = new Promise((resolve) => (finishBody = resolve))
    const readBody = vi.fn(() => body)
    const { answers } = stubApi({ me: () => Object.assign(loggedOut(), { json: readBody }), login: loggedIn })
    renderPages('/login', <CheckAgain />)
    await waitFor(() => expect(readBody).toHaveBeenCalled())

    answers.me = failure(500, 'Internal server error')
    fireEvent.click(screen.getByRole('button', { name: 'Check again' })) // cancels the first check
    await submit()
    expect(await findLogout()).toBeTruthy()

    await act(async () => finishBody({ error: 'Authentication required' }))
    expect(isLoggedIn()).toBe(true)
  })
})

describe('header', () => {
  const linkNames = () => header().getAllByRole('link').map((link) => link.textContent)

  it('shows only the home link while checking, then the page links and the logout button', async () => {
    const me = deferred()
    stubApi({ me: me.answer })
    renderPages('/')

    expect(linkNames()).toEqual(['SnapURL-AI'])
    expect(isLoggedIn()).toBe(false)
    await me.send(loggedIn())
    expect(await findLogout()).toBeTruthy()
    expect(linkNames()).toEqual(['SnapURL-AI', 'Dashboard', 'My Links', 'Profile'])
    expect(header().getByRole('link', { name: 'Dashboard' }).getAttribute('href')).toBe('/dashboard')
    expect(header().getByRole('link', { name: 'My Links' }).getAttribute('href')).toBe('/links')
    expect(header().getByRole('link', { name: 'Profile' }).getAttribute('href')).toBe('/profile')
  })

  it.each([
    { state: 'logged out', me: loggedOut },
    { state: 'unknown because the check failed', me: networkFailure },
  ])('shows the login and register links when $state', async ({ me }) => {
    stubApi({ me })
    renderPages('/')

    await header().findByRole('link', { name: 'Log in' })
    expect(linkNames()).toEqual(['SnapURL-AI', 'Log in', 'Register'])
    expect(isLoggedIn()).toBe(false)
  })
})

describe('logout', () => {
  async function logOutFromPrivatePage(logout: Answer) {
    const { requestsTo } = stubApi({ me: loggedIn, logout })
    const visited = renderPages('/links')
    fireEvent.click(await findLogout())
    return { visited, requestsTo }
  }

  it('goes from a private page to the home page without passing through /login', async () => {
    const { visited } = await logOutFromPrivatePage(noContent)

    expect(await screen.findByRole('heading', { name: 'Home page' })).toBeTruthy()
    expect(await header().findByRole('link', { name: 'Log in' })).toBeTruthy()
    expect(address()).toBe('/')
    expect(visited).not.toContain('/login')
    expect(visited.at(-1)).toBe('/')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('logs out here after a 500, but warns about other devices', async () => {
    const { visited } = await logOutFromPrivatePage(failure(500, INTERNAL))

    expect((await screen.findByRole('alert')).textContent).toBe(
      "You're logged out here, but other devices may still be logged in.",
    )
    expect(screen.getByRole('heading', { name: 'Home page' })).toBeTruthy()
    expect(isLoggedIn()).toBe(false)
    expect(visited).not.toContain('/login')
  })

  it.each([
    { cause: '403', answer: failure(403, INTERNAL) },
    { cause: '429', answer: failure(429, INTERNAL) },
    { cause: '502', answer: failure(502, INTERNAL) },
    { cause: 'no connection', answer: networkFailure },
  ])('stays on the page and logged in after $cause', async ({ answer }) => {
    await logOutFromPrivatePage(answer)

    expect((await screen.findByRole('alert')).textContent).toBe(LOGOUT_FAILED)
    expect(screen.getByRole('heading', { name: 'Private page' })).toBeTruthy()
    expect((await findLogout()).disabled).toBe(false)
  })

  it('does not carry an old warning into the next login', async () => {
    stubApi({ me: loggedIn, logout: failure(500, INTERNAL), login: loggedIn })
    renderPages('/links')
    fireEvent.click(await findLogout())
    await screen.findByRole('alert')

    fireEvent.click(header().getByRole('link', { name: 'Log in' }))
    await submit()
    await findLogout()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('sends one request when clicked twice', async () => {
    const { requestsTo } = await logOutFromPrivatePage(noAnswer)

    const button = await findLogout()
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(requestsTo('/api/auth/logout')).toHaveLength(1)
  })
})

describe('focus after navigation', () => {
  const expectFocusOn = async (name: string) => {
    const title = await screen.findByRole('heading', { level: 1, name })
    expect(document.activeElement).toBe(title)
  }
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

  // Both pages use the same form, so React must not treat them as one page.
  describe.each([
    { from: '/login', headerLink: 'Register', formLink: 'Create an account', first: 'Log in', second: 'Create an account' },
    { from: '/register', headerLink: 'Log in', formLink: 'Log in', first: 'Create an account', second: 'Log in' },
  ])('from $from to "$second"', ({ from, headerLink, formLink, first, second }) => {
    async function open() {
      stubApi({ me: loggedOut })
      renderApp(from)
      await screen.findByLabelText('Email')
      expect(document.activeElement).toBe(document.body)
    }

    it('moves to the heading after the header link', async () => {
      await open()
      activate(header().getByRole('link', { name: headerLink }))
      await expectFocusOn(second)
    })

    it('moves to the heading after the link under the form', async () => {
      await open()
      activate(main().getByRole('link', { name: formLink }))
      await expectFocusOn(second)
    })

    it('moves to the heading after Back and after Forward', async () => {
      await open()
      activate(main().getByRole('link', { name: formLink }))
      await screen.findByRole('heading', { level: 1, name: second })
      act(() => email().focus())
      await goInHistory(-1)
      await expectFocusOn(first)
      act(() => email().focus())
      await goInHistory(1)
      await expectFocusOn(second)
    })
  })

  it.each([
    { name: 'login', path: '/login', title: 'Dashboard' },
    { name: 'registration', path: '/register', title: 'Dashboard' },
    { name: 'login on the way to My Links', path: '/links', title: 'My Links' },
  ])('moves to the heading after $name', async ({ path, title }) => {
    stubApi({ analytics: noAnswer, me: loggedOut, login: loggedIn, register: loggedIn })
    renderApp(path)
    await screen.findByLabelText('Email')
    act(() => password().focus())
    await submit()
    await expectFocusOn(title)
  })

  it('moves to the home heading after logout', async () => {
    stubApi({ me: loggedIn, logout: noContent })
    renderApp('/links')
    activate(await findLogout())
    await expectFocusOn('SnapURL-AI')
  })

  it('leaves the password focused after a failed login that followed a page change', async () => {
    stubApi({ me: loggedOut, login: failure(401, 'Invalid email or password') })
    renderApp('/register')
    activate(await header().findByRole('link', { name: 'Log in' }))
    await expectFocusOn('Log in')
    await submit()
    await screen.findByRole('alert')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) }) // shows a late focus change
    expect(document.activeElement).toBe(password())
  })
})
