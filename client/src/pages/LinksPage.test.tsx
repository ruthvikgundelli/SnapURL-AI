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
type Answers = { me?: Answer; list?: Answer; create?: Answer }

const LINKS = '/api/links'

function answerFor(answers: Answers, url: string, method: string): Answer {
  if (url === '/api/auth/me') return answers.me ?? loggedIn
  if (url === LINKS && method === 'POST') return answers.create!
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
    fetchMock.mock.calls.filter(([url, init]) => url.startsWith(LINKS) && init?.method !== 'POST')
  return {
    answers,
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

  it('keeps the rows and ignores a second click while loading', async () => {
    const { answers, listCalls } = await renderFirstPage()
    const before = listCalls().length

    answers.list = noAnswer
    loadMore()
    const loading = button('Loading…')
    expect(loading.disabled).toBe(true)
    fireEvent.click(loading)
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
