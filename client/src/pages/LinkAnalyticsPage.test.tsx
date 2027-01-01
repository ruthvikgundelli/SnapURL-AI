import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { BrowserRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AnalysisView, Issue, Link, LinkReport } from '../api.ts'
import App from '../App.tsx'
import { SessionProvider } from '../auth/SessionProvider.tsx'

const user = { id: 'u1', email: 'a@example.com', name: null, createdAt: '2026-12-01T00:00:00.000Z' }

// jsdom has no layout, so Recharts would draw nothing. The chart itself is tested with the dashboard.
vi.mock('recharts', () => {
  const nothing = () => null
  return {
    ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
    BarChart: () => <div data-testid="chart" />,
    Bar: nothing,
    CartesianGrid: nothing,
    Tooltip: nothing,
    XAxis: nothing,
    YAxis: nothing,
  }
})

const GENERIC = 'Something went wrong. Please try again.'
const NO_RESPONSE = 'Could not reach the server. Please try again.'
// What a server must never send, but might.
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/analytics/analytics-service.ts:42'

const makeLink = (id: string): Link => ({
  id,
  code: `code-${id}`,
  shortUrl: `https://snap.example/${id}`,
  originalUrl: `https://example.com/${id}`,
  expiresAt: null,
  profileTitle: null,
  createdAt: '2026-12-20T12:00:00.000Z',
})
const makeReport = (id: string, changes: Partial<LinkReport> = {}): LinkReport => ({
  link: makeLink(id),
  range: { timeZone: 'America/New_York', from: '2026-12-24', to: '2026-12-25', interval: 'day' },
  totals: { inRange: 12, allTime: 345 },
  series: [
    { date: '2026-12-24', clicks: 0 },
    { date: '2026-12-25', clicks: 12 },
  ],
  referrers: [],
  otherReferrerClicks: 0,
  devices: [],
  browsers: [],
  ...changes,
})

const loggedIn = () => Response.json({ user })
const loggedOut = () => Response.json({ error: 'Authentication required' }, { status: 401 })
const noAnswer = () => new Promise<Response>(() => {})
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const failure = (status: number, error: string, retryAfter?: string) => () =>
  Response.json({ error }, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
const missing = failure(404, 'Link not found')
const report = (id: string, changes?: Partial<LinkReport>) => () => Response.json(makeReport(id, changes))
const zoneRefused = () => {
  const issues: Issue[] = [{ path: 'timeZone', message: 'Unknown time zone' }]
  return Response.json({ error: 'Invalid query parameters', issues }, { status: 400 })
}

type Answer = (url: string) => Response | Promise<Response>
type Answers = { me?: Answer; login?: Answer; link?: Answer; analysis?: Answer; analytics?: Answer }

function answerFor(answers: Answers, url: string): Answer {
  if (url === '/api/auth/me') return answers.me ?? loggedIn
  if (url === '/api/auth/login') return answers.login!
  if (url.endsWith('/analysis')) return answers.analysis ?? noAnswer
  if (url.startsWith('/api/links/')) return answers.link ?? noAnswer
  return answers.analytics ?? noAnswer
}

// Like the real fetch, it rejects when the request is aborted, unless `ignoreAbort` lets its answer
// through late. Tests may change `answers`.
function stubApi(answers: Answers = {}, { ignoreAbort = false } = {}) {
  const fetchMock = vi.fn(
    (url: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        if (!ignoreAbort) init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
        Promise.resolve(answerFor(answers, url)(url)).then(resolve, reject)
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  // StrictMode starts the first request for a link twice and aborts the first one.
  const requests = () =>
    fetchMock.mock.calls
      .filter(([url]) => url.startsWith('/api/analytics'))
      .map(([url, init]) => {
        const { pathname, searchParams } = new URL(url, window.location.origin)
        return { path: pathname, query: Object.fromEntries(searchParams), signal: init!.signal! }
      })
  const signalsFor = (path: string) =>
    fetchMock.mock.calls.filter(([url]) => url === path).map(([, init]) => init!.signal!)
  return { answers, requests, signalsFor }
}

const pageOf = (id: string) => `/links/${id}/analytics`

function renderPage(id = 'a', Page = App, Provider = SessionProvider) {
  window.history.replaceState(null, '', pageOf(id))
  return render(
    <StrictMode>
      <BrowserRouter>
        <Provider>
          <Page />
        </Provider>
      </BrowserRouter>
    </StrictMode>,
  )
}

const heading = () => screen.findByRole('heading', { level: 1, name: 'Link analytics' })
const main = () => within(screen.getByRole('main'))
const total = (label: string) => screen.getByText(label).nextElementSibling?.textContent
const findTotals = () => screen.findByText('All-time clicks')
const notFound = () => screen.findByRole('heading', { level: 1, name: 'Link not found' })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const destination = (id: string) => screen.queryByRole('link', { name: `https://example.com/${id}` })

// lazy() keeps its first result. Load the page now, before a test below resets the modules,
// or it would get a second api.ts that never reports an ended session.
beforeAll(async () => {
  stubApi()
  renderPage()
  await heading()
  cleanup()
})

describe('access', () => {
  it('sends a logged-out visitor to login without asking for analytics, then back to the same link', async () => {
    const { requests } = stubApi({ me: loggedOut, login: loggedIn })
    renderPage('a')

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(requests()).toEqual([])
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: user.email } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } })
    fireEvent.click(main().getByRole('button'))
    expect(await heading()).toBeTruthy()
    expect(window.location.pathname).toBe(pageOf('a'))
  })
})

function stubTimeZone(timeZone: string) {
  const options = new Intl.DateTimeFormat().resolvedOptions()
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...options, timeZone })
}

describe('request', () => {
  it("asks for this link's clicks for 30 days by day in the browser's time zone", async () => {
    stubTimeZone('Asia/Kolkata')
    const { requests } = stubApi()
    renderPage('a')

    await heading()
    expect(requests().at(-1)).toMatchObject({
      path: '/api/analytics/links/a',
      query: { timeZone: 'Asia/Kolkata', days: '30', interval: 'day' },
    })
  })

  it('encodes an id with special characters', async () => {
    const { requests } = stubApi()
    renderPage('a%2Fb%3Fc')

    await heading()
    expect(requests().at(-1)!.path).toBe('/api/analytics/links/a%2Fb%3Fc')
  })
})

describe('link details', () => {
  it('shows no link details until they arrive, then the link and its report', async () => {
    const { answers } = stubApi()
    const { unmount } = renderPage('a')
    await heading()
    expect(main().getByRole('link', { name: 'My Links' }).getAttribute('href')).toBe('/links')
    expect(main().getByRole('status').textContent).toBe('Loading analytics…')
    expect(main().getAllByRole('link')).toHaveLength(1)
    unmount()

    answers.analytics = report('a')
    renderPage('a')
    await findTotals()
    expect(screen.getByRole('link', { name: 'https://snap.example/a' })).toBeTruthy()
    expect(destination('a')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy https://snap.example/a' })).toBeTruthy()
    expect(total('Clicks in this period')).toBe('12')
    expect(total('All-time clicks')).toBe('345')
    expect(screen.getByTestId('chart')).toBeTruthy()
  })

  it('opens the short URL and the destination in a new tab without passing this page on', async () => {
    stubApi({ analytics: report('a') })
    renderPage('a')

    await findTotals()
    for (const href of ['https://snap.example/a', 'https://example.com/a']) {
      const link = screen.getByRole('link', { name: href })
      expect(link.getAttribute('href')).toBe(href)
      expect(link).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' })
    }
  })

  it.each([
    { when: 'there have never been any clicks', totals: { inRange: 0, allTime: 0 }, message: /^No clicks yet/ },
    { when: 'only this period is empty', totals: { inRange: 0, allTime: 7 }, message: 'No clicks in this period.' },
  ])('keeps the link details when $when', async ({ totals, message }) => {
    stubApi({ analytics: report('a', { totals }) })
    renderPage('a')

    expect(await screen.findByText(message)).toBeTruthy()
    expect(destination('a')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy https://snap.example/a' })).toBeTruthy()
  })
})

describe('not found', () => {
  // The whole page: the heading and one link, so nothing old and nothing from the server.
  function expectOnlyNotFound() {
    expect(screen.getByRole('main').textContent).toBe('Link not foundGo to My Links')
    expect(main().getByRole('link', { name: 'Go to My Links' }).getAttribute('href')).toBe('/links')
    expect(main().queryByRole('button')).toBeNull()
    expect(main().queryByRole('combobox')).toBeNull()
  }

  it('says so without a Retry, the controls or anything from the server', async () => {
    stubApi({ analytics: failure(404, INTERNAL) })
    renderPage('a')

    await notFound()
    expectOnlyNotFound()
  })

  it('replaces everything when the link is gone after Refresh, and moves focus to the heading', async () => {
    const { answers } = stubApi({ analytics: report('a') })
    renderPage('a')

    await findTotals()
    answers.analytics = missing
    button('Refresh').focus()
    fireEvent.click(button('Refresh'))
    const title = await notFound()
    expect(document.activeElement).toBe(title)
    expectOnlyNotFound()
  })
})

const ZONE_NOTICE = "Your timezone isn't supported, so dates are shown in UTC."
const choosePeriod = (days: string) =>
  fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), { target: { value: days } })

describe('other errors and controls', () => {
  it.each([
    { cause: 'a 429', answer: failure(429, 'Too many requests', '30'), message: /30 seconds/ },
    { cause: 'a 503', answer: failure(503, 'Server is busy, please try again'), message: /^Server is busy/ },
    { cause: 'a 500', answer: failure(500, INTERNAL), message: GENERIC },
    { cause: 'no connection', answer: networkFailure, message: NO_RESPONSE },
  ])('shows a safe message after $cause, and Retry loads the report', async ({ answer, message }) => {
    const { answers } = stubApi({ analytics: answer })
    renderPage('a')

    expect(within(await screen.findByRole('alert')).getByText(message)).toBeTruthy()
    expect(main().queryByText(INTERNAL)).toBeNull()
    expect(destination('a')).toBeNull()
    answers.analytics = report('a')
    fireEvent.click(button('Retry'))
    await findTotals()
    expect(destination('a')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('goes to login when the session ends while the page is open', async () => {
    const { answers } = stubApi({ analytics: report('a') })
    renderPage('a')

    await findTotals()
    answers.analytics = loggedOut
    fireEvent.click(button('Refresh'))
    await waitFor(() => expect(window.location.pathname).toBe('/login'))
  })

  it('moves focus to the login heading when the session ends after Refresh', async () => {
    const { answers } = stubApi({ analytics: report('a') })
    renderPage('a')

    await findTotals()
    answers.analytics = loggedOut
    button('Refresh').focus()
    fireEvent.click(button('Refresh'))
    const title = await screen.findByRole('heading', { level: 1, name: 'Log in' })
    expect(document.activeElement).toBe(title)
  })

  it('keeps the link details, but not the old numbers, while a new period loads or fails', async () => {
    const { answers, requests } = stubApi({ analytics: report('a') })
    renderPage('a')

    await findTotals()
    answers.analytics = noAnswer
    choosePeriod('7')
    expect(requests().at(-1)).toMatchObject({ path: '/api/analytics/links/a', query: { days: '7' } })
    expect(destination('a')).toBeTruthy()
    expect(screen.queryByText('All-time clicks')).toBeNull()

    answers.analytics = failure(500, INTERNAL)
    choosePeriod('90')
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(destination('a')).toBeTruthy()
  })

  it('asks for the same link again in UTC when the server refuses the time zone', async () => {
    stubTimeZone('Mars/Olympus')
    const { requests } = stubApi({ analytics: (url) => (url.includes('Mars') ? zoneRefused() : report('a')()) })
    renderPage('a')

    expect(await screen.findByText(ZONE_NOTICE)).toBeTruthy()
    await findTotals()
    expect(requests().at(-1)).toMatchObject({ path: '/api/analytics/links/a', query: { timeZone: 'UTC' } })
    expect(destination('a')).toBeTruthy()
  })
})

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  // A copy each, because a body can be read only once.
  return { answer: () => response.then((sent) => sent.clone()), send: (value: Response) => act(async () => send(value)) }
}

// Like the browser's Back button: the address changes and the app stays open.
const goTo = (id: string) =>
  act(async () => {
    window.history.pushState(null, '', pageOf(id))
    window.dispatchEvent(new PopStateEvent('popstate'))
  })

describe('switching links', () => {
  const byLink = (answers: Record<string, Answer>) => (url: string) =>
    answers[new URL(url, window.location.origin).pathname.split('/').at(-1)!]!(url)

  it('removes the first link and its numbers at once, and starts with the default controls', async () => {
    const { requests } = stubApi({ analytics: byLink({ a: report('a'), b: noAnswer }) })
    renderPage('a')

    await findTotals()
    choosePeriod('7')
    await findTotals()
    await goTo('b')
    expect(destination('a')).toBeNull()
    expect(screen.queryByText('All-time clicks')).toBeNull()
    expect(main().getByRole('status').textContent).toBe('Loading analytics…')
    expect(requests().at(-1)).toMatchObject({ path: '/api/analytics/links/b', query: { days: '30' } })
  })

  it('shows a valid link after a missing one', async () => {
    stubApi({ analytics: byLink({ a: missing, b: report('b') }) })
    renderPage('a')

    await notFound()
    await goTo('b')
    await findTotals()
    expect(destination('b')).toBeTruthy()
    expect(screen.queryByText('Link not found')).toBeNull()
  })

  it('cancels the request when the page is left', async () => {
    const { requests } = stubApi()
    renderPage('a')

    await heading()
    const { signal } = requests().at(-1)!
    expect(signal.aborted).toBe(false)
    fireEvent.click(main().getByRole('link', { name: 'My Links' }))
    await waitFor(() => expect(signal.aborted).toBe(true))
  })

  describe.each([
    { outcome: 'success', late: report('a', { totals: { inRange: 1, allTime: 1 } }) },
    { outcome: '404', late: missing },
  ])('a late $outcome, when fetch ignores the cancellation', ({ late }) => {
    it('from the first link never appears under the second', async () => {
      const first = deferred()
      const second = deferred()
      const analytics = byLink({ a: first.answer, b: second.answer })
      const { requests } = stubApi({ analytics }, { ignoreAbort: true })
      renderPage('a')
      await heading()
      await goTo('b')
      const forFirst = requests().filter(({ path }) => path.endsWith('/a'))
      expect(forFirst.length).toBeGreaterThan(0)
      expect(forFirst.every(({ signal }) => signal.aborted)).toBe(true)

      await first.send(late())
      expect(destination('a')).toBeNull()
      expect(screen.queryByText('Link not found')).toBeNull()
      expect(main().getByRole('status').textContent).toBe('Loading analytics…')

      await second.send(report('b')())
      expect(destination('b')).toBeTruthy()
      expect(destination('a')).toBeNull()
      expect(total('Clicks in this period')).toBe('12')
    })

    it('from an older period is dropped on the same link', async () => {
      const older = deferred()
      const newer = deferred()
      const analytics = (url: string) => (url.includes('days=30') ? older : newer).answer()
      const { requests } = stubApi({ analytics }, { ignoreAbort: true })
      renderPage('a')
      await heading()
      choosePeriod('7')
      expect(requests().at(-2)!.signal.aborted).toBe(true)

      await older.send(late())
      expect(destination('a')).toBeNull()
      expect(screen.queryByText('Link not found')).toBeNull()
      expect(main().getByRole('status').textContent).toBe('Loading analytics…')

      await newer.send(report('a')())
      expect(destination('a')).toBeTruthy()
      expect(total('Clicks in this period')).toBe('12')
    })
  })
})

describe('page analysis', () => {
  const link = (id: string, originalUrl = `https://example.com/${id}`) => () =>
    Response.json({ ...makeLink(id), originalUrl })
  const analysis = (summary?: string) => () => {
    const about = { url: 'https://example.com/a', isCurrent: true }
    const body: AnalysisView = {
      enabled: true,
      analysis: summary === undefined ? null : {
        job: { status: 'succeeded', errorCode: null, requestedAt: '2026-12-29T09:59:00.000Z', ...about },
        result: { summary, category: 'other', topics: [], analysedAt: '2026-12-29T10:00:00.000Z', ...about },
      },
    }
    return Response.json(body)
  }
  const analyse = () => screen.findByRole('button', { name: 'Analyse page' })

  it.each([
    { cause: 'fails with a 500', analytics: failure(500, INTERNAL), message: GENERIC },
    { cause: 'has no connection', analytics: networkFailure, message: NO_RESPONSE },
  ])('works while the report $cause, and stays when Retry works', async ({ analytics, message }) => {
    const { answers } = stubApi({ link: link('a'), analysis: analysis(), analytics })
    renderPage('a')

    const control = await analyse()
    expect(destination('a')).toBeTruthy()
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    answers.analytics = report('a')
    fireEvent.click(button('Retry'))
    await findTotals()
    expect(button('Analyse page')).toBe(control)
  })

  it('works while the report has not answered', async () => {
    stubApi({ link: link('a'), analysis: analysis('About shoes.') })
    renderPage('a')

    expect(await screen.findByText('About shoes.')).toBeTruthy()
    expect(screen.getByText('Loading analytics…')).toBeTruthy()
    expect(button('Refresh')).toBeTruthy()
  })

  it('works when only the request for the link fails, without an extra error', async () => {
    stubApi({ link: failure(500, INTERNAL), analysis: analysis(), analytics: report('a') })
    renderPage('a')

    await findTotals()
    expect(await analyse()).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('asks for no analysis before the link is known, or when it is missing', async () => {
    const { answers, signalsFor } = stubApi()
    const { unmount } = renderPage('a')
    await heading()
    expect(screen.queryByRole('heading', { name: 'Page analysis' })).toBeNull()
    unmount()

    answers.link = missing
    renderPage('a')
    await notFound()
    expect(signalsFor('/api/links/a/analysis')).toEqual([])
  })

  it('leaves the report working when the analysis fails', async () => {
    stubApi({ link: link('a'), analysis: failure(500, INTERNAL), analytics: report('a') })
    renderPage('a')

    await findTotals()
    expect((await screen.findByRole('alert')).textContent).toBe(GENERIC)
    expect(button('Check again')).toBeTruthy()
    expect(total('All-time clicks')).toBe('345')
    expect(main().queryByText(INTERNAL)).toBeNull()
  })

  it('says the link is not found when the analysis request finds it gone', async () => {
    stubApi({ link: link('a'), analysis: missing, analytics: report('a') })
    renderPage('a')
    expect(await notFound()).toBeTruthy()
  })

  it('goes to login when the session ends', async () => {
    stubApi({ link: link('a'), analysis: loggedOut })
    renderPage('a')
    await waitFor(() => expect(window.location.pathname).toBe('/login'))
  })

  it('never replaces a newer link from the report with a late answer', async () => {
    const late = deferred()
    const analytics = report('a', { link: { ...makeLink('a'), originalUrl: 'https://new.example/' } })
    stubApi({ link: late.answer, analysis: analysis(), analytics })
    renderPage('a')

    await findTotals()
    await late.send(link('a')())
    expect(destination('a')).toBeNull()
    expect(screen.getByRole('link', { name: 'https://new.example/' })).toBeTruthy()
  })

  it('reads the analysis again when Refresh brings a new destination, but not otherwise', async () => {
    const { answers, signalsFor } = stubApi({ link: link('a'), analysis: analysis('About the old page.'), analytics: report('a') })
    renderPage('a')
    await findTotals()
    await screen.findByText('About the old page.')
    const asked = signalsFor('/api/links/a/analysis').length
    fireEvent.click(button('Refresh'))
    await findTotals()
    expect(signalsFor('/api/links/a/analysis')).toHaveLength(asked)

    answers.analytics = report('a', { link: { ...makeLink('a'), originalUrl: 'https://new.example/' } })
    answers.analysis = analysis('About the new page.')
    fireEvent.click(button('Refresh'))
    expect(await screen.findByText('About the new page.')).toBeTruthy()
    expect(screen.queryByText('About the old page.')).toBeNull()
  })

  it('cancels both requests when the page is left', async () => {
    const { answers, signalsFor } = stubApi({ analysis: noAnswer })
    renderPage('a')
    await heading()
    const [waiting] = signalsFor('/api/links/a').slice(-1)
    expect(waiting.aborted).toBe(false)
    answers.link = link('b')
    await goTo('b')
    expect(waiting.aborted).toBe(true)
    await screen.findByText('Loading page analysis…')
    const [reading] = signalsFor('/api/links/b/analysis').slice(-1)
    fireEvent.click(main().getByRole('link', { name: 'My Links' }))
    await waitFor(() => expect(reading.aborted).toBe(true))
  })

  it.each(['link', 'analysis'] as const)("never shows a late answer for one link's %s under another", async (late) => {
    const first = deferred()
    const byLink = (forA: Answer, forB: Answer) => (url: string) => (url.includes('/a') && !url.includes('/links/b') ? forA : forB)(url)
    stubApi(
      late === 'link'
        ? { link: byLink(first.answer, link('b')), analysis: analysis('About b.') }
        : { link: byLink(link('a'), link('b')), analysis: byLink(first.answer, analysis('About b.')) },
      { ignoreAbort: true },
    )
    renderPage('a')
    await heading()
    if (late === 'analysis') await screen.findByText('Loading page analysis…')
    await goTo('b')
    expect(await screen.findByText('About b.')).toBeTruthy()
    await first.send(late === 'link' ? link('a')() : analysis('About a.')())
    expect(destination('b')).toBeTruthy()
    expect(destination('a')).toBeNull()
    expect(screen.getByText('About b.')).toBeTruthy()
    expect(screen.queryByText('About a.')).toBeNull()
  })
})

describe('when the page cannot be downloaded', () => {
  afterEach(() => {
    vi.doUnmock('./LinkAnalyticsPage.tsx')
    vi.resetModules()
  })

  it('says so and keeps the header', async () => {
    vi.resetModules()
    vi.doMock('./LinkAnalyticsPage.tsx', () => {
      throw new TypeError('Failed to fetch dynamically imported module')
    })
    // Fresh copies, because lazy() remembers its first result.
    const { default: FreshApp } = await import('../App.tsx')
    const { SessionProvider: FreshProvider } = await import('../auth/SessionProvider.tsx')
    stubApi()
    renderPage('a', FreshApp, FreshProvider)

    // React can hold back the replacement of a loading message for a moment.
    const alert = within(await screen.findByRole('alert', undefined, { timeout: 3000 }))
    expect(alert.getByRole('heading', { level: 1, name: "This page didn't load" })).toBeTruthy()
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'My Links' })).toBeTruthy()
  })
})
