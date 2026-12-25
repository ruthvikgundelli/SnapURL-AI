import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { listLinks, setUnauthorizedHandler } from './api.ts'
import App from './App.tsx'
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
