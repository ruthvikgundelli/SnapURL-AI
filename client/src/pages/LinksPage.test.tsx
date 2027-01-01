import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { BrowserRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Issue, Link } from '../api.ts'
import App from '../App.tsx'
import { SessionProvider } from '../auth/SessionProvider.tsx'

const user = { id: 'u1', email: 'a@example.com', name: null, createdAt: '2026-12-01T00:00:00.000Z' }

const GENERIC = 'Something went wrong. Please try again.'
const NO_RESPONSE = 'Could not reach the server. Please try again.'
const EMPTY = 'You have no links yet. Create your first one above.'
// What a server must never send, but might.
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/links/link-service.ts:42'

const makeLink = (code: string, changes: Partial<Link> = {}): Link => ({
  id: `id-${code}`,
  code,
  shortUrl: `http://localhost:5050/${code}`,
  originalUrl: `https://example.com/${code}`,
  expiresAt: null,
  profileTitle: null,
  createdAt: '2026-12-20T12:00:00.000Z',
  ...changes,
})

const loggedIn = () => Response.json({ user })
const loggedOut = () => Response.json({ error: 'Authentication required' }, { status: 401 })
const page = (links: Link[], nextCursor: string | null = null) => () => Response.json({ links, nextCursor })
const emptyList = page([])
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const noAnswer = () => new Promise<Response>(() => {})
const failure = (status: number, error: string, retryAfter?: string) => () =>
  Response.json({ error }, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })

type Answer = () => Response | Promise<Response>
type Answers = { me?: Answer; list?: Answer; create?: Answer; change?: Answer }

const LINKS = '/api/links'

function answerFor(answers: Answers, url: string, method: string): Answer {
  if (url === '/api/auth/me') return answers.me ?? loggedIn
  if (url === LINKS && method === 'POST') return answers.create!
  if (method === 'PATCH') return answers.change!
  return answers.list ?? emptyList
}

// Listing and creating share an address, so this answers by method too. Like the
// real fetch, it rejects when the request is aborted. Tests may change `answers`.
function stubApi(answers: Answers = {}) {
  const fetchMock = vi.fn(
    (url: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
        Promise.resolve(answerFor(answers, url, init.method ?? 'GET')()).then(resolve, reject)
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  // StrictMode starts the first request twice and aborts the first one.
  const listCalls = () =>
    fetchMock.mock.calls.filter(([url, init]) => url.startsWith(LINKS) && (init?.method ?? 'GET') === 'GET')
  return {
    answers,
    changes: () =>
      fetchMock.mock.calls
        .filter(([, init]) => !['GET', 'POST'].includes(init?.method ?? 'GET'))
        .map(([url, init]) => [init?.method, url, JSON.parse(String(init?.body))]),
    createBodies: () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body))),
    listCalls,
    listUrls: () => listCalls().map(([url]) => url),
  }
}
const created = (link: Link) => () => Response.json(link, { status: 201 })
const invalid = (...issues: Issue[]) => () =>
  Response.json({ error: 'Invalid request body', issues }, { status: 400 })

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  return { answer: () => response, send: (value: Response) => act(async () => send(value)) }
}

function renderLinks() {
  window.history.replaceState(null, '', '/links')
  return render(
    <StrictMode>
      <BrowserRouter>
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
    </StrictMode>,
  )
}

const heading = () => screen.findByRole('heading', { level: 1, name: 'My Links' })

describe('access', () => {
  it('shows the page to a logged-in user', async () => {
    stubApi()
    renderLinks()

    expect(await heading()).toBeTruthy()
  })

  it('sends a logged-out visitor to login without asking for links', async () => {
    const { listCalls } = stubApi({ me: loggedOut })
    renderLinks()

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(listCalls()).toEqual([])
  })
})

const shortLink = (code: string) => screen.getByRole<HTMLAnchorElement>('link', { name: `http://localhost:5050/${code}` })
const findShortLink = (code: string) =>
  screen.findByRole<HTMLAnchorElement>('link', { name: `http://localhost:5050/${code}` })
const rows = () => screen.getAllByRole('listitem')
const rowCodes = () => rows().map((row) => within(row).getAllByRole('link')[0]!.textContent!.split('/').pop())
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const loadMore = () => fireEvent.click(button('Load more'))
const listStatus = () => screen.getByRole('list').nextElementSibling
// Like a real press: the button has focus when it is clicked.
const press = (name: string) => {
  button(name).focus()
  fireEvent.click(button(name))
}

describe('list', () => {
  it('shows loading, then the links in the order the server sent', async () => {
    const list = deferred()
    stubApi({ list: list.answer })
    renderLinks()

    expect(await screen.findByText('Loading your links…')).toBeTruthy()
    expect(screen.queryByText(EMPTY)).toBeNull()
    await list.send(page([makeLink('new'), makeLink('old')])())
    expect(rowCodes()).toEqual(['new', 'old'])
    expect(screen.queryByText('Loading your links…')).toBeNull()
    expect(screen.queryByText(EMPTY)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('says so when there are no links', async () => {
    stubApi()
    renderLinks()

    expect(await screen.findByText(EMPTY)).toBeTruthy()
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it.each([
    { name: 'a network failure', list: networkFailure, message: NO_RESPONSE },
    { name: 'a 500', list: failure(500, INTERNAL), message: GENERIC },
    { name: 'a 400', list: failure(400, 'Invalid query parameters'), message: GENERIC },
  ])('shows an error after $name, and Retry loads the list', async ({ list, message }) => {
    const { answers } = stubApi({ list })
    renderLinks()

    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.queryByText(EMPTY)).toBeNull()
    answers.list = page([makeLink('a')])
    fireEvent.click(button('Retry'))
    expect(await findShortLink('a')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('goes to login when the session has ended', async () => {
    stubApi({ list: loggedOut })
    renderLinks()

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
  })

  it('aborts the request when the user leaves the page', async () => {
    const { listCalls } = stubApi({ list: noAnswer })
    const { unmount } = renderLinks()
    await heading()
    expect(listCalls().some(([, init]) => !init?.signal?.aborted)).toBe(true)

    unmount()
    expect(listCalls().every(([, init]) => init?.signal?.aborted)).toBe(true)
  })
})

describe('load more', () => {
  async function renderFirstPage() {
    const api = stubApi({ list: page([makeLink('a'), makeLink('b')], 'next+1') })
    renderLinks()
    await findShortLink('a')
    return api
  }

  it('asks for the next page, appends it and stops at the last page', async () => {
    const { answers, listUrls } = await renderFirstPage()

    answers.list = page([makeLink('c')])
    loadMore()
    await findShortLink('c')
    expect(rowCodes()).toEqual(['a', 'b', 'c'])
    expect(listUrls().at(-1)).toBe('/api/links?cursor=next%2B1')
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('shows a link once when the next page repeats it', async () => {
    const { answers } = await renderFirstPage()

    answers.list = page([makeLink('b'), makeLink('c')])
    loadMore()
    await findShortLink('c')
    expect(rowCodes()).toEqual(['a', 'b', 'c'])
  })

  it('keeps the rows and ignores more clicks while loading', async () => {
    const { answers, listCalls } = await renderFirstPage()
    const before = listCalls().length

    answers.list = noAnswer
    loadMore()
    const loading = button('Loading…')
    // A disabled button would lose focus in a real browser.
    expect(loading.disabled).toBe(false)
    expect(loading.getAttribute('aria-disabled')).toBe('true')
    for (let click = 0; click < 5; click++) fireEvent.click(loading)
    expect(listCalls().length).toBe(before + 1)
    expect(rowCodes()).toEqual(['a', 'b'])
  })

  it('keeps the rows after a failure, and Retry asks for the same page', async () => {
    const { answers, listUrls } = await renderFirstPage()

    answers.list = failure(500, INTERNAL)
    loadMore()
    expect((await screen.findByRole('alert')).textContent).toBe(GENERIC)
    expect(rowCodes()).toEqual(['a', 'b'])
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()

    answers.list = page([makeLink('c')])
    fireEvent.click(button('Retry'))
    await findShortLink('c')
    expect(rowCodes()).toEqual(['a', 'b', 'c'])
    expect(listUrls().slice(-2)).toEqual(['/api/links?cursor=next%2B1', '/api/links?cursor=next%2B1'])
  })

  it('moves focus to the first new link', async () => {
    const { answers } = await renderFirstPage()

    answers.list = page([makeLink('c'), makeLink('d')])
    button('Load more').focus()
    loadMore()
    await findShortLink('c')
    expect(document.activeElement).toBe(shortLink('c'))
  })

  it('leaves focus alone when the user has moved on', async () => {
    const { answers } = await renderFirstPage()

    const next = deferred()
    answers.list = next.answer
    button('Load more').focus()
    loadMore()
    shortLink('a').focus()
    await next.send(page([makeLink('c')])())
    expect(shortLink('c')).toBeTruthy()
    expect(document.activeElement).toBe(shortLink('a'))
  })

  it('leaves focus alone when the user moves on just before the new rows appear', async () => {
    const { answers } = await renderFirstPage()

    const next = deferred()
    answers.list = next.answer
    press('Load more')
    // Inside act, React has the answer but has not drawn it yet.
    await act(async () => {
      await next.send(page([makeLink('c')], 'next+2')())
      await new Promise((resolve) => setTimeout(resolve))
      expect(rowCodes()).toEqual(['a', 'b'])
      button('Create link').focus()
    })
    expect(rowCodes()).toEqual(['a', 'b', 'c'])
    expect(document.activeElement).toBe(button('Create link'))
  })

  it('keeps focus on the button through failures, then moves it to the first new link', async () => {
    const { answers } = await renderFirstPage()
    answers.list = failure(500, INTERNAL)

    for (const name of ['Load more', 'Retry']) {
      press(name)
      expect(document.activeElement).toBe(button('Loading…'))
      await screen.findByRole('alert')
      expect(document.activeElement).toBe(button('Retry'))
    }
    answers.list = page([makeLink('c')], 'next+2')
    press('Retry')
    await findShortLink('c')
    expect(document.activeElement).toBe(shortLink('c'))
  })

  it('moves focus to the last link when the last page has only links already shown', async () => {
    const { answers } = await renderFirstPage()

    answers.list = page([makeLink('b')])
    press('Load more')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Loading…' })).toBeNull())
    expect(rowCodes()).toEqual(['a', 'b'])
    expect(document.activeElement).toBe(shortLink('b'))
  })

  it('keeps focus on Load more when a page has only links already shown but more remain', async () => {
    const { answers } = await renderFirstPage()

    answers.list = page([makeLink('b')], 'next+2')
    press('Load more')
    await screen.findByRole('button', { name: 'Load more' })
    expect(document.activeElement).toBe(button('Load more'))
  })
})

// jsdom has no layout or colors, so these check what keeps the button still and
// its outline at full strength. The sizes and contrast were measured in Chrome.
describe('the button while loading', () => {
  it.each([
    ['on the first page', failure(500, INTERNAL)],
    ['after Load more', page([makeLink('a')], 'next+1')],
  ])('stays in place when Retry removes the error, %s', async (_name, first) => {
    const { answers, listCalls } = stubApi({ list: first })
    renderLinks()
    const control = await screen.findByRole('button', { name: /^(Retry|Load more)$/ })
    answers.list = failure(500, INTERNAL)
    if (control.textContent === 'Load more') press('Load more')
    const alert = await screen.findByRole('alert')
    const row = control.parentElement!

    // Beside the button, after it, in a row that keeps its height without it.
    expect(alert.parentElement).toBe(row)
    expect(row.firstElementChild).toBe(control)
    expect(row.className).toMatch(/min-h-15 .*sm:min-h-10/) // three lines on a phone

    const before = listCalls().length
    answers.list = noAnswer
    press('Retry')
    fireEvent.click(control)
    expect(screen.queryByRole('alert')).toBeNull()
    expect([...row.children]).toEqual([control])
    expect(document.activeElement).toBe(control)
    expect(listCalls().length).toBe(before + 1)
  })

  it('dims its label, not its focus outline', async () => {
    const { answers } = stubApi({ list: page([makeLink('a')], 'next+1') })
    renderLinks()
    await findShortLink('a')
    answers.list = noAnswer
    press('Load more')

    const { className } = button('Loading…')
    // Opacity would fade the outline too.
    expect(className).not.toContain('opacity')
    expect(className).toContain('aria-disabled:text-slate-400')
    expect(className).toContain('focus-visible:outline-blue-500')
  })

  it('stays dark enough for its focus outline when hovered', async () => {
    stubApi({ list: failure(500, INTERNAL) })
    renderLinks()

    // Measured in Chrome: slate-700 left the blue outline under 3:1.
    expect((await screen.findByRole('button', { name: 'Retry' })).className).toContain('hover:bg-slate-800')
  })
})

// The rows that replace the button can put a link under the mouse.
describe('a second click where the button was', () => {
  const spot = { left: 24, right: 136, top: 500, bottom: 536 } as DOMRect
  const inside = { detail: 1, clientX: 60, clientY: 520 }
  afterEach(() => void Reflect.deleteProperty(navigator, 'clipboard'))
  // False when the page cancelled the click.
  const clickLink = (init: MouseEventInit) => fireEvent.click(shortLink('new'), init)

  async function loadRowsWith(name: 'Retry' | 'Load more', detail = 1) {
    const { answers } = stubApi({ list: name === 'Retry' ? failure(500, INTERNAL) : page([makeLink('old')], 'next+1') })
    renderLinks()
    const control = await screen.findByRole('button', { name })
    vi.spyOn(control, 'getBoundingClientRect').mockReturnValue(spot)
    answers.list = page([makeLink('new')])
    fireEvent.click(control, { detail })
    await findShortLink('new')
  }

  it.each(['Retry', 'Load more'] as const)('opens and copies nothing right after %s', async (name) => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await loadRowsWith(name)

    expect(clickLink(inside)).toBe(false)
    fireEvent.click(screen.getByRole('link', { name: 'Analytics for http://localhost:5050/new' }), inside)
    expect(window.location.pathname).toBe('/links')
    fireEvent.click(screen.getByRole('button', { name: 'Copy http://localhost:5050/new' }), inside)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('leaves every other click alone', async () => {
    await loadRowsWith('Load more')

    expect(clickLink({ ...inside, clientY: 560 })).toBe(true) // elsewhere
    expect(clickLink({ ...inside, clientX: 200 })).toBe(true)
    expect(clickLink({ ...inside, detail: 0 })).toBe(true) // the keyboard
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 500)
    expect(clickLink(inside)).toBe(true) // later
  })

  it('opens nothing at the first spot when the button moves and is clicked again while loading', async () => {
    const { answers } = stubApi({ list: page([makeLink('old')], 'next+1') })
    renderLinks()
    const control = await screen.findByRole('button', { name: 'Load more' })
    const rect = vi.spyOn(control, 'getBoundingClientRect').mockReturnValue(spot)
    const next = deferred()
    answers.list = next.answer
    fireEvent.click(control, inside)
    rect.mockReturnValue({ ...spot, top: 700, bottom: 736 })
    fireEvent.click(control, { ...inside, clientY: 720 })
    await next.send(page([makeLink('new')])())

    expect(clickLink(inside)).toBe(false)
  })

  it.each(['Retry', 'Load more'] as const)('leaves a mouse click alone after %s by keyboard', async (name) => {
    await loadRowsWith(name, 0)

    expect(clickLink(inside)).toBe(true)
  })
})

it('leaves focus alone when the first page loads', async () => {
  stubApi({ list: page([makeLink('a')]) })
  renderLinks()

  await findShortLink('a')
  expect(document.activeElement).toBe(document.body)
})

describe('focus after Retry on the first page', () => {
  async function renderFailed() {
    const api = stubApi({ list: networkFailure })
    renderLinks()
    await screen.findByRole('alert')
    return api
  }

  it('stays on the button while loading, then moves to the first link', async () => {
    const { answers } = await renderFailed()

    const next = deferred()
    answers.list = next.answer
    press('Retry')
    expect(document.activeElement).toBe(button('Loading…'))
    // The button already says it, so the status would say it twice.
    expect(listStatus()?.textContent).toBe('')
    await next.send(page([makeLink('a'), makeLink('b')])())
    expect(document.activeElement).toBe(shortLink('a'))
  })

  it('stays on Retry each time it fails, then moves to the first link', async () => {
    const { answers } = await renderFailed()

    for (let attempt = 0; attempt < 2; attempt++) {
      press('Retry')
      const alert = await screen.findByRole('alert')
      expect(document.activeElement).toBe(button('Retry'))
      expect(alert.previousElementSibling).toBe(button('Retry'))
    }
    answers.list = page([makeLink('a')])
    press('Retry')
    await findShortLink('a')
    expect(document.activeElement).toBe(shortLink('a'))
  })

  it('sends one request for rapid clicks, even before the page redraws', async () => {
    const { answers, listCalls } = await renderFailed()
    const before = listCalls().length

    answers.list = noAnswer
    const retry = button('Retry')
    act(() => {
      retry.click()
      retry.click()
    })
    for (let click = 0; click < 3; click++) fireEvent.click(retry)
    expect(listCalls().length).toBe(before + 1)
  })

  it('moves to the empty message when there are no links', async () => {
    const { answers } = await renderFailed()

    answers.list = emptyList
    press('Retry')
    const message = await screen.findByText(EMPTY)
    expect(document.activeElement).toBe(message)
  })

  it.each([
    { name: 'succeeds', answer: page([makeLink('a')]) },
    { name: 'fails', answer: failure(500, INTERNAL) },
  ])('leaves focus alone when the user has moved on and Retry $name', async ({ answer }) => {
    const { answers } = await renderFailed()

    const next = deferred()
    answers.list = next.answer
    press('Retry')
    expect(document.activeElement).toBe(button('Loading…'))
    button('Create link').focus()
    await next.send(await answer())
    expect(screen.queryByRole('button', { name: 'Loading…' })).toBeNull()
    expect(document.activeElement).toBe(button('Create link'))
  })

  it('ignores a late answer to an aborted request', async () => {
    const stale = deferred()
    const lists: Answer[] = [stale.answer, networkFailure]
    stubApi({ list: () => (lists.shift() ?? noAnswer)() })
    // Without its signal, the request that StrictMode aborts can still be answered.
    const stub = fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => stub(url, { ...init, signal: null }))
    renderLinks()
    await screen.findByRole('alert')

    press('Retry')
    await stale.send(page([makeLink('stale')])())
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(document.activeElement).toBe(button('Loading…'))
  })
})

describe('rows', () => {
  async function renderRow(changes: Partial<Link> = {}) {
    stubApi({ list: page([makeLink('a', changes)]) })
    renderLinks()
    await screen.findByRole('listitem')
    return within(rows()[0]!)
  }

  it('shows the short URL as sent, the destination and the created date', async () => {
    const row = await renderRow({ shortUrl: 'https://snap.example/a', createdAt: '2026-12-20T12:00:00.000Z' })

    expect(row.getByRole('link', { name: 'https://snap.example/a' }).getAttribute('href')).toBe('https://snap.example/a')
    expect(row.getByRole('link', { name: 'https://example.com/a' }).getAttribute('href')).toBe('https://example.com/a')
    const time = row.getByText(/2026/, { selector: 'time' })
    expect(time.getAttribute('datetime')).toBe('2026-12-20T12:00:00.000Z')
  })

  it('opens both addresses in a new tab without passing this page on', async () => {
    const row = await renderRow()

    const links = row.getAllByRole('link', { name: /^http/ })
    expect(links).toHaveLength(2)
    for (const link of links) expect(link).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' })
  })

  it("links to each link's own analytics in the same tab", async () => {
    const { answers } = stubApi({ list: page([makeLink('a'), makeLink('b', { id: 'x/y?z' })]) })
    renderLinks()

    const first = await screen.findByRole('link', { name: 'Analytics for http://localhost:5050/a' })
    const second = screen.getByRole('link', { name: 'Analytics for http://localhost:5050/b' })
    expect(first.getAttribute('href')).toBe('/links/id-a/analytics')
    expect(second.getAttribute('href')).toBe('/links/x%2Fy%3Fz/analytics')
    expect(first.getAttribute('target')).toBeNull()
    answers.list = noAnswer // the stub also uses this for the analytics request
    fireEvent.click(first)
    expect(await screen.findByRole('heading', { level: 1, name: 'Link analytics' })).toBeTruthy()
    expect(window.location.pathname).toBe('/links/id-a/analytics')
  })

  it.each([
    { when: 'in the past', expiresAt: '2026-12-24T23:59:59.999Z', expired: true },
    { when: 'exactly now', expiresAt: '2026-12-25T00:00:00.000Z', expired: true },
    { when: 'in the future', expiresAt: '2026-12-25T00:00:00.001Z', expired: false },
    { when: 'never', expiresAt: null, expired: false },
  ])('expiry $when: Expired label is $expired', async ({ expiresAt, expired }) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-25T00:00:00.000Z'))
    const row = await renderRow({ expiresAt })

    expect(row.queryByText('Expired') !== null).toBe(expired)
  })

  it('shows a very long destination in full and lets it wrap', async () => {
    const originalUrl = `https://example.com/${'a'.repeat(2028)}`
    const row = await renderRow({ originalUrl })

    expect(originalUrl).toHaveLength(2048)
    // jsdom has no layout, so this checks the class; the browser check covers real wrapping.
    expect(row.getByRole('link', { name: originalUrl }).className).toContain('break-all')
  })
})

describe('create', () => {
  const URL_TEXT = 'https://example.com/page'
  const url = () => screen.getByLabelText<HTMLInputElement>('URL')
  const alias = () => screen.getByLabelText<HTMLInputElement>('Custom alias (optional)')
  const errorOf = (input: HTMLInputElement) => {
    const ids = input.getAttribute('aria-describedby')?.split(' ') ?? []
    const id = ids.find((name) => name.endsWith('-error'))
    return id ? document.getElementById(id)!.textContent : null
  }

  async function submit(aliasText = '') {
    fireEvent.change(await screen.findByLabelText('URL'), { target: { value: URL_TEXT } })
    fireEvent.change(alias(), { target: { value: aliasText } })
    fireEvent.click(button('Create link'))
  }

  function expectTypedValuesKept(aliasText: string) {
    expect(url().value).toBe(URL_TEXT)
    expect(alias().value).toBe(aliasText)
    expect(button('Create link').disabled).toBe(false)
  }

  it('requires a URL but leaves its format to the server', async () => {
    stubApi()
    renderLinks()

    expect(await screen.findByLabelText('URL')).toMatchObject({ type: 'text', required: true })
    expect(alias().required).toBe(false)
  })

  it.each([
    { typed: '', body: { url: URL_TEXT } },
    { typed: '   ', body: { url: URL_TEXT } },
    { typed: '  my-link ', body: { url: URL_TEXT, alias: 'my-link' } },
  ])('sends $body for the alias "$typed"', async ({ typed, body }) => {
    const { createBodies } = stubApi({ create: created(makeLink('new')) })
    renderLinks()

    await submit(typed)
    await findShortLink('new')
    expect(createBodies()).toEqual([body])
  })

  it('puts the returned link on top, clears the form and says so', async () => {
    stubApi({ list: page([makeLink('old')]), create: created(makeLink('my-link')) })
    renderLinks()
    await findShortLink('old')

    await submit('My-Link')
    await findShortLink('my-link')
    expect(rowCodes()).toEqual(['my-link', 'old'])
    expect([url().value, alias().value]).toEqual(['', ''])
    expect(screen.getByText('Link created: http://localhost:5050/my-link').getAttribute('role')).toBe('status')
    expect(document.activeElement).toBe(url())
  })

  it('replaces the empty message with the first link', async () => {
    stubApi({ create: created(makeLink('first')) })
    renderLinks()
    await screen.findByText(EMPTY)

    await submit()
    await findShortLink('first')
    expect(screen.queryByText(EMPTY)).toBeNull()
  })

  it.each([
    { when: 'includes it', listed: ['new', 'old'] },
    { when: 'was read before it existed', listed: ['old'] },
  ])('keeps a link created while the first page loads, when that page $when', async ({ listed }) => {
    const list = deferred()
    stubApi({ list: list.answer, create: created(makeLink('new')) })
    renderLinks()

    await submit()
    await findShortLink('new')
    expect(rowCodes()).toEqual(['new'])
    await list.send(page(listed.map((code) => makeLink(code)))())
    expect(rowCodes()).toEqual(['new', 'old'])
  })

  it('shows a new link once when the first page brings it before the create response', async () => {
    const list = deferred()
    const create = deferred()
    stubApi({ list: list.answer, create: create.answer })
    renderLinks()

    await submit()
    await list.send(page([makeLink('new'), makeLink('old')])())
    await create.send(created(makeLink('new'))())
    expect(screen.getByText(/^Link created/)).toBeTruthy()
    expect(rowCodes()).toEqual(['new', 'old'])
  })

  it('shows each 400 message under its field and focuses the first', async () => {
    stubApi({
      create: invalid(
        { path: 'url', message: 'URL must start with http:// or https://' },
        { path: 'alias', message: 'This alias is reserved' },
      ),
    })
    renderLinks()

    await submit('api')
    await waitFor(() => expect(errorOf(url())).toBe('URL must start with http:// or https://'))
    expect(errorOf(alias())).toBe('This alias is reserved')
    expect(url().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(url())
    expectTypedValuesKept('api')
  })

  it.each([
    { name: 'a 400', create: invalid({ path: 'alias', message: 'This alias is reserved' }), message: 'This alias is reserved' },
    { name: 'a 409', create: failure(409, 'This alias is already taken'), message: 'This alias is already taken' },
  ])('shows $name about the alias under the alias field', async ({ create, message }) => {
    stubApi({ create })
    renderLinks()

    await submit('taken')
    await waitFor(() => expect(errorOf(alias())).toBe(message))
    expect(errorOf(url())).toBeNull()
    expect(document.activeElement).toBe(alias())
    expect(screen.queryByRole('alert')).toBeNull()
    expectTypedValuesKept('taken')
  })

  it.each([
    {
      name: 'a 429 with a wait',
      create: failure(429, 'Too many requests, please try again later', '30'),
      message: 'Too many requests, please try again later. Try again in about 30 seconds.',
    },
    {
      name: 'a 429 without one',
      create: failure(429, 'Too many requests, please try again later'),
      message: 'Too many requests, please try again later',
    },
    { name: 'a 403', create: failure(403, 'Request origin not allowed'), message: 'Request origin not allowed' },
    { name: 'a 500', create: failure(500, INTERNAL), message: GENERIC },
    { name: 'a network failure', create: networkFailure, message: NO_RESPONSE },
  ])('shows a safe message after $name and keeps the form', async ({ create, message }) => {
    stubApi({ create })
    renderLinks()

    await submit('mine')
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.queryByText(INTERNAL, { exact: false })).toBeNull()
    expectTypedValuesKept('mine')
  })

  it('sends one request for a double submit', async () => {
    const { createBodies } = stubApi({ create: noAnswer })
    renderLinks()

    await submit()
    expect(button('Creating…').disabled).toBe(true)
    fireEvent.submit(url().form!)
    expect(createBodies()).toHaveLength(1)
  })

  it('clears an old error and an old success on the next submit', async () => {
    const { answers } = stubApi({ create: failure(500, INTERNAL) })
    renderLinks()
    await submit()
    await screen.findByRole('alert')

    answers.create = created(makeLink('new'))
    await submit()
    await findShortLink('new')
    expect(screen.queryByRole('alert')).toBeNull()

    answers.create = noAnswer
    await submit()
    expect(screen.queryByText(/^Link created/)).toBeNull()
  })

  it('goes to login when the session has ended', async () => {
    stubApi({ create: loggedOut })
    renderLinks()

    await submit()
    await waitFor(() => expect(window.location.pathname).toBe('/login'))
  })
})

describe('copy', () => {
  const SHORT_URL = 'http://localhost:5050/a'
  const COPY = `Copy ${SHORT_URL}`
  const selectedText = () => {
    const input = screen.getByLabelText<HTMLInputElement>(`Short URL ${SHORT_URL}`)
    expect(input.readOnly).toBe(true)
    expect(document.activeElement).toBe(input)
    return input.value.slice(input.selectionStart!, input.selectionEnd!)
  }

  // jsdom has no clipboard, like a browser on a plain http page.
  const setClipboard = (writeText: (text: string) => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard')
    vi.useRealTimers()
  })

  async function renderRows() {
    stubApi({ list: page([makeLink('a'), makeLink('b')]) })
    renderLinks()
    await findShortLink('a')
  }
  const clickCopy = () => act(async () => void fireEvent.click(button(COPY)))

  it('names each button after its short URL', async () => {
    await renderRows()

    expect(button(COPY)).toBeTruthy()
    expect(button('Copy http://localhost:5050/b')).toBeTruthy()
  })

  it('copies the exact short URL and says so for 3 seconds', async () => {
    const writeText = vi.fn(async () => {})
    setClipboard(writeText)
    await renderRows()
    vi.useFakeTimers()

    await clickCopy()
    expect(writeText.mock.calls).toEqual([[SHORT_URL]])
    expect(screen.getByText('Copied').getAttribute('role')).toBe('status')
    act(() => void vi.advanceTimersByTime(2999))
    expect(screen.queryByText('Copied')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(1))
    expect(screen.queryByText('Copied')).toBeNull()
  })

  it('shows "Copied" for 3 full seconds after a second copy', async () => {
    setClipboard(async () => {})
    await renderRows()
    vi.useFakeTimers()

    await clickCopy()
    act(() => void vi.advanceTimersByTime(2000))
    await clickCopy()
    act(() => void vi.advanceTimersByTime(2999))
    expect(screen.queryByText('Copied')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(1))
    expect(screen.queryByText('Copied')).toBeNull()
  })

  it.each([
    { when: 'the browser refuses', prepare: () => setClipboard(() => Promise.reject(new Error('NotAllowedError'))) },
    { when: 'there is no clipboard', prepare: () => {} },
  ])('offers the short URL, already selected, when $when', async ({ prepare }) => {
    prepare()
    await renderRows()

    await clickCopy()
    expect(screen.getByRole('alert').textContent).toBe('Could not copy. Copy the selected URL instead.')
    expect(selectedText()).toBe(SHORT_URL)
    expect(screen.queryByText('Copied')).toBeNull()
  })

  it('removes the message when a later copy works', async () => {
    await renderRows()
    await clickCopy()
    expect(screen.getByRole('alert')).toBeTruthy()

    setClipboard(async () => {})
    await clickCopy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('Copied')).toBeTruthy()
  })
})

describe('the title on the profile', () => {
  const FULL = 'Your profile already shows 50 links. Remove one before adding another.'
  const a = makeLink('a', { profileTitle: 'Title A' })
  const b = makeLink('b')
  const nameOf = (label: string, code: string) => `${label}: http://localhost:5050/${code}`
  const pressIn = (code: string, label: string) => press(nameOf(label, code))
  const titleField = (code: string) =>
    screen.getByRole<HTMLInputElement>('textbox', { name: nameOf('Title on your profile', code) })
  const typeTitle = (code: string, value: string) => fireEvent.change(titleField(code), { target: { value } })
  const rowOf = (code: string) => within(shortLink(code).closest('li')!)
  const changed = (link: Link) => () => Response.json(link)

  async function open(answers: Answers = {}) {
    const api = stubApi({ list: page([a, b], 'next+1'), ...answers })
    renderLinks()
    await findShortLink('a')
    return api
  }

  it('updates only the changed row, with the link the server returned', async () => {
    const newUrl = 'https://example.com/changed-elsewhere'
    const { changes } = await open({ change: changed({ ...b, profileTitle: 'Title B', originalUrl: newUrl }) })
    pressIn('b', 'Add to profile')
    typeTitle('b', 'Title B')
    pressIn('b', 'Save')

    expect(await rowOf('b').findByText('On your profile: Title B')).toBeTruthy()
    expect(rowOf('b').getByRole('link', { name: newUrl })).toBeTruthy()
    expect(rowOf('a').getByText('On your profile: Title A')).toBeTruthy()
    expect(rowCodes()).toEqual(['a', 'b'])
    expect(document.activeElement).toBe(button(nameOf('Edit title', 'b')))
    expect(changes()).toEqual([['PATCH', '/api/links/id-b', { profileTitle: 'Title B' }]])
  })

  it('keeps the link in the list when it leaves the profile', async () => {
    const { changes } = await open({ change: changed({ ...a, profileTitle: null }) })
    pressIn('a', 'Remove from profile')

    await screen.findByRole('button', { name: nameOf('Add to profile', 'a') })
    expect(rowCodes()).toEqual(['a', 'b'])
    expect(changes()).toEqual([['PATCH', '/api/links/id-a', { profileTitle: null }]])
  })

  it('keeps the drafts of two rows apart, each with its own field', async () => {
    await open()
    pressIn('a', 'Edit title')
    typeTitle('a', 'Draft A')
    pressIn('b', 'Add to profile')
    typeTitle('b', 'Draft B')

    expect([titleField('a').value, titleField('b').value]).toEqual(['Draft A', 'Draft B'])
    const ids = [...document.querySelectorAll('[id]')].map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
    pressIn('a', 'Cancel')
    expect(titleField('b').value).toBe('Draft B')
  })

  it('a row can change while another one is still saving', async () => {
    const slow = deferred()
    const { answers } = await open({ change: slow.answer })
    pressIn('a', 'Remove from profile')
    answers.change = changed({ ...b, profileTitle: 'Title B' })
    pressIn('b', 'Add to profile')
    typeTitle('b', 'Title B')
    pressIn('b', 'Save')
    await rowOf('b').findByText('On your profile: Title B')
    await slow.send(changed({ ...a, profileTitle: null })())

    expect(button(nameOf('Add to profile', 'a'))).toBeTruthy()
    expect(rowOf('b').getByText('On your profile: Title B')).toBeTruthy()
    expect(document.activeElement).toBe(button(nameOf('Edit title', 'b')))
  })

  it('keeps a draft while more links load, and Load more still moves the focus to the first new link', async () => {
    const { answers } = await open()
    pressIn('b', 'Add to profile')
    typeTitle('b', 'Draft B')
    answers.list = page([makeLink('c')])
    press('Load more')
    await findShortLink('c')

    expect(titleField('b').value).toBe('Draft B')
    expect(document.activeElement).toBe(shortLink('c'))
  })

  it('leaves the focus in the field when the user goes back to a draft while more links load', async () => {
    const { answers } = await open()
    pressIn('b', 'Add to profile')
    const more = deferred()
    answers.list = more.answer
    press('Load more')
    titleField('b').focus()
    typeTitle('b', 'Draft B')
    await more.send(page([makeLink('c')])())

    expect(rowCodes()).toEqual(['a', 'b', 'c'])
    expect(titleField('b').value).toBe('Draft B')
    expect(document.activeElement).toBe(titleField('b'))
  })

  it('a save that ends while more links load takes no focus from Load more, and is not undone by them', async () => {
    const save = deferred()
    const more = deferred()
    const { answers } = await open({ change: save.answer })
    pressIn('b', 'Add to profile')
    typeTitle('b', 'Title B')
    pressIn('b', 'Save')
    answers.list = more.answer
    press('Load more')
    await save.send(changed({ ...b, profileTitle: 'Title B' })())
    expect(document.activeElement).toBe(button('Loading…'))
    await more.send(page([b, makeLink('c')])()) // b as it was before the save

    expect(rowCodes()).toEqual(['a', 'b', 'c'])
    expect(rowOf('b').getByText('On your profile: Title B')).toBeTruthy()
    expect(document.activeElement).toBe(shortLink('c'))
  })

  it('a full profile keeps the draft, which can be saved after another link is removed', async () => {
    const { answers } = await open({ change: failure(409, FULL) })
    pressIn('b', 'Add to profile')
    typeTitle('b', 'Title B')
    pressIn('b', 'Save')
    expect((await rowOf('b').findByRole('alert')).textContent).toBe(FULL)

    answers.change = changed({ ...a, profileTitle: null })
    pressIn('a', 'Remove from profile')
    await rowOf('a').findByRole('button', { name: nameOf('Add to profile', 'a') })
    expect(titleField('b').value).toBe('Title B')
    answers.change = changed({ ...b, profileTitle: 'Title B' })
    pressIn('b', 'Save')
    expect(await rowOf('b').findByText('On your profile: Title B')).toBeTruthy()
  })

  it('notes an expired link that is on the profile', async () => {
    const expiresAt = '2020-01-01T00:00:00.000Z'
    await open({ list: page([{ ...a, expiresAt }, { ...b, expiresAt }, makeLink('c', { profileTitle: 'C' })]) })

    expect(rowOf('a').getByText('Hidden while expired')).toBeTruthy()
    expect(screen.getAllByText('Hidden while expired')).toHaveLength(1)
  })

  it('offers a new link to the profile', async () => {
    await open({ create: created(makeLink('new')) })
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.com/new' } })
    press('Create link')
    await findShortLink('new')
    pressIn('new', 'Add to profile')

    expect(document.activeElement).toBe(titleField('new'))
  })

  it('goes to login when the session has ended', async () => {
    await open({ change: loggedOut })
    pressIn('a', 'Remove from profile')

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
  })
})
