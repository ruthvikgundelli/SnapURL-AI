import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { BrowserRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AccountReport, Issue } from '../api.ts'
import App from '../App.tsx'
import { SessionProvider } from '../auth/SessionProvider.tsx'

const user = { id: 'u1', email: 'a@example.com', name: null, createdAt: '2026-12-01T00:00:00.000Z' }

// jsdom has no layout, so Recharts would draw nothing. This only shows whether the chart is there;
// the same numbers are tested through the table.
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
const NEVER_CLICKED = 'No clicks yet. Share a short link to see activity here.'
const NONE_IN_PERIOD = 'No clicks in this period.'
// What a server must never send, but might.
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/analytics/analytics-service.ts:42'
const ZONE_NOTICE = "Your timezone isn't supported, so dates are shown in UTC."

const makeReport = (changes: Partial<AccountReport> = {}): AccountReport => ({
  range: { timeZone: 'America/New_York', from: '2026-12-23', to: '2026-12-25', interval: 'day' },
  totals: { inRange: 1200, allTime: 34567 },
  series: [
    { date: '2026-12-23', clicks: 1000 },
    { date: '2026-12-24', clicks: 0 },
    { date: '2026-12-25', clicks: 200 },
  ],
  referrers: [],
  otherReferrerClicks: 0,
  devices: [],
  browsers: [],
  topLinks: [],
  ...changes,
})

const loggedIn = () => Response.json({ user })
const loggedOut = () => Response.json({ error: 'Authentication required' }, { status: 401 })
const noAnswer = () => new Promise<Response>(() => {})
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const failure = (status: number, error: string, retryAfter?: string) => () =>
  Response.json({ error }, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
const report = (changes?: Partial<AccountReport>) => () => Response.json(makeReport(changes))
const invalid = (...issues: Issue[]) => () =>
  Response.json({ error: 'Invalid query parameters', issues }, { status: 400 })
const zoneRefused = invalid({ path: 'timeZone', message: 'Unknown time zone' })

type Answer = (url: string) => Response | Promise<Response>
type Answers = { me?: Answer; login?: Answer; analytics?: Answer }

function answerFor(answers: Answers, url: string): Answer {
  if (url === '/api/auth/me') return answers.me ?? loggedIn
  if (url === '/api/auth/login') return answers.login!
  return answers.analytics ?? noAnswer
}

// Like the real fetch, it rejects when the request is aborted. Tests may change `answers`.
// A cancelled request fails, as in a browser, unless `ignoreAbort` lets its answer through late.
function stubApi(answers: Answers = {}, { ignoreAbort = false } = {}) {
  const fetchMock = vi.fn(
    (url: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        if (!ignoreAbort) init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
        Promise.resolve(answerFor(answers, url)(url)).then(resolve, reject)
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  // StrictMode starts the first request twice and aborts the first one.
  const requests = () => fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/analytics'))
  const queries = () =>
    requests().map(([url]) => Object.fromEntries(new URL(url, window.location.origin).searchParams))
  return { answers, requests, queries }
}

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  // A copy each, because a body can be read only once.
  return { answer: () => response.then((sent) => sent.clone()), send: (value: Response) => act(async () => send(value)) }
}

function renderDashboard(Page = App, Provider = SessionProvider) {
  window.history.replaceState(null, '', '/dashboard')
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

const heading = () => screen.findByRole('heading', { level: 1, name: 'Dashboard' })
const main = () => within(screen.getByRole('main'))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const status = () => main().getByRole('status').textContent
const total = (label: string) => screen.getByText(label).nextElementSibling?.textContent
const findTotals = () => screen.findByText('All-time clicks')
const number = (value: number) => value.toLocaleString()
// Noon in the local zone is on the right calendar day everywhere.
const day = (date: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) =>
  new Date(`${date}T12:00:00`).toLocaleDateString(undefined, options)

// lazy() keeps its first result. Load the page now, before a test below resets the modules,
// or it would get a second api.ts that never reports an ended session.
beforeAll(async () => {
  stubApi()
  renderDashboard()
  await heading()
  cleanup()
})

describe('access', () => {
  it('shows the page to a logged-in user', async () => {
    stubApi()
    renderDashboard()

    expect(await heading()).toBeTruthy()
  })

  it('sends a logged-out visitor to login without asking for analytics, then back', async () => {
    const { requests } = stubApi({ me: loggedOut, login: loggedIn })
    renderDashboard()

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(requests()).toEqual([])
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: user.email } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } })
    fireEvent.click(within(screen.getByRole('main')).getByRole('button'))
    expect(await heading()).toBeTruthy()
    expect(window.location.pathname).toBe('/dashboard')
  })
})

function stubTimeZone(timeZone: string | undefined) {
  const options = new Intl.DateTimeFormat().resolvedOptions()
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...options, timeZone: timeZone! })
}

describe('request and time zone', () => {
  it("asks for 30 days by day in the browser's time zone", async () => {
    stubTimeZone('Asia/Kolkata')
    const { queries } = stubApi()
    renderDashboard()

    await heading()
    expect(queries().at(-1)).toEqual({ timeZone: 'Asia/Kolkata', days: '30', interval: 'day' })
  })

  it('asks for UTC when the browser has no time zone', async () => {
    stubTimeZone(undefined)
    const { queries } = stubApi()
    renderDashboard()

    await heading()
    expect(queries().at(-1)).toMatchObject({ timeZone: 'UTC' })
  })

  it('asks once more in UTC when the server refuses the time zone, and says so', async () => {
    stubTimeZone('Mars/Olympus')
    const { queries } = stubApi({ analytics: (url) => (url.includes('Mars') ? zoneRefused() : report()()) })
    renderDashboard()

    expect(await screen.findByText(ZONE_NOTICE)).toBeTruthy()
    expect(queries().map((query) => query.timeZone)).toEqual(['Mars/Olympus', 'Mars/Olympus', 'UTC'])
    expect(queries().at(-1)).toMatchObject({ days: '30', interval: 'day' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows an error instead of asking again when the server refuses UTC', async () => {
    stubTimeZone('UTC')
    const { requests } = stubApi({ analytics: zoneRefused })
    renderDashboard()

    expect((await screen.findByRole('alert')).textContent).toContain(GENERIC)
    expect(requests()).toHaveLength(2) // the two from StrictMode
    expect(screen.queryByText(ZONE_NOTICE)).toBeNull()
  })
})

describe('states', () => {
  it('shows loading, then both totals with the dates and time zone the server used', async () => {
    const analytics = deferred()
    stubApi({ analytics: analytics.answer })
    renderDashboard()

    await heading()
    expect(status()).toBe('Loading analytics…')
    expect(screen.queryByText('All-time clicks')).toBeNull()
    await analytics.send(report()())
    expect(total('Clicks in this period')).toBe(number(1200))
    expect(total('All-time clicks')).toBe(number(34567))
    expect(status()).toBe(`${number(1200)} clicks from ${day('2026-12-23')} to ${day('2026-12-25')} (America/New_York)`)
    expect(screen.getByText(/best effort/)).toBeTruthy()
  })

  it('says "click" for one click', async () => {
    stubApi({ analytics: report({ totals: { inRange: 1, allTime: 1 } }) })
    renderDashboard()

    await findTotals()
    expect(status()).toMatch(/^1 click from /)
  })

  it('points to My Links when there have never been any clicks', async () => {
    stubApi({ analytics: report({ totals: { inRange: 0, allTime: 0 } }) })
    renderDashboard()

    await screen.findByText(NEVER_CLICKED, { exact: false })
    expect(main().getByRole('link', { name: 'My Links' }).getAttribute('href')).toBe('/links')
    expect(screen.queryByText(NONE_IN_PERIOD)).toBeNull()
    expect(screen.queryByText('All-time clicks')).toBeNull()
  })

  it('keeps the totals when only this period is empty', async () => {
    stubApi({ analytics: report({ totals: { inRange: 0, allTime: 7 } }) })
    renderDashboard()

    await screen.findByText(NONE_IN_PERIOD)
    expect(total('Clicks in this period')).toBe('0')
    expect(total('All-time clicks')).toBe('7')
    expect(screen.queryByText(NEVER_CLICKED, { exact: false })).toBeNull()
  })

  it.each([
    { cause: 'a 429', answer: failure(429, 'Too many requests', '30'), message: 'Too many requests. Try again in about 30 seconds.' },
    { cause: 'a 503', answer: failure(503, 'Server is busy, please try again'), message: 'Server is busy, please try again' },
    { cause: 'a 500', answer: failure(500, INTERNAL), message: GENERIC },
    { cause: 'an unexpected 400', answer: invalid({ path: 'days', message: INTERNAL }), message: GENERIC },
    { cause: 'no connection', answer: networkFailure, message: NO_RESPONSE },
  ])('shows a safe message after $cause, and Retry loads the report', async ({ answer, message }) => {
    const { answers, requests } = stubApi({ analytics: answer })
    renderDashboard()

    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.queryByText(NEVER_CLICKED, { exact: false })).toBeNull()
    expect(screen.queryByText('All-time clicks')).toBeNull()
    expect(requests()).toHaveLength(2) // the two from StrictMode; nothing retries by itself

    answers.analytics = report()
    fireEvent.click(button('Retry'))
    expect(document.activeElement).toBe(button('Refresh'))
    expect(await findTotals()).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(requests()).toHaveLength(3)
  })

  it('goes to login when the session has ended', async () => {
    stubApi({ analytics: loggedOut })
    renderDashboard()

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

// The text of each row in the list under a heading.
const rows = (title: string) => {
  const section = screen.getByRole('heading', { level: 2, name: title }).closest('section')!
  return within(section).getAllByRole('listitem').map((row) => row.textContent)
}

describe('lists', () => {
  const totals = { inRange: 1000, allTime: 5000 }

  it("shows devices and browsers in the server's order, with counts and shares", async () => {
    // Not in order of clicks, so sorting in the client would show.
    const devices = [{ name: 'Desktop', clicks: 250 }, { name: 'Mobile', clicks: 750 }]
    const browsers = [{ name: 'Safari', clicks: 4 }, { name: 'Chrome', clicks: 996 }]
    stubApi({ analytics: report({ totals, devices, browsers }) })
    renderDashboard()

    await findTotals()
    expect(rows('Devices')).toEqual(['Desktop250 (25%)', 'Mobile750 (75%)'])
    expect(rows('Browsers')).toEqual(['Safari4 (<1%)', 'Chrome996 (100%)'])
  })

  it('shows referrers as plain text, with names for the unknown and the rest', async () => {
    const referrers = [{ referrer: null, clicks: 600 }, { referrer: 'https://news.example', clicks: 300 }]
    stubApi({ analytics: report({ totals, referrers, otherReferrerClicks: 100 }) })
    renderDashboard()

    await findTotals()
    expect(rows('Referrers')).toEqual([
      'Direct or unknown600 (60%)',
      'https://news.example300 (30%)',
      'Other referrers100 (10%)',
    ])
    expect(screen.queryByRole('link', { name: /news\.example/ })).toBeNull()
  })

  it('leaves out "Other referrers" when there are none', async () => {
    stubApi({ analytics: report({ totals, referrers: [{ referrer: null, clicks: 1000 }] }) })
    renderDashboard()

    await findTotals()
    expect(rows('Referrers')).toEqual(['Direct or unknown1,000 (100%)'.replace('1,000', number(1000))])
  })

  it('shows top links with a safe link to each destination', async () => {
    const topLinks = [
      { id: 'b', code: 'second', originalUrl: 'https://b.example/page', clicks: 100 },
      { id: 'a', code: 'first', originalUrl: 'https://a.example/', clicks: 900 },
    ]
    stubApi({ analytics: report({ totals, topLinks }) })
    renderDashboard()

    await findTotals()
    expect(rows('Top links')).toEqual([
      'secondhttps://b.example/page100 (10%)',
      'firsthttps://a.example/900 (90%)',
    ])
    const link = screen.getByRole('link', { name: 'https://b.example/page' })
    expect(link.getAttribute('href')).toBe('https://b.example/page')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it("links each top link's code to its own analytics in the same tab", async () => {
    const topLinks = [
      { id: 'x/y?z', code: 'second', originalUrl: 'https://b.example/page', clicks: 100 },
      { id: 'a', code: 'first', originalUrl: 'https://a.example/', clicks: 900 },
    ]
    const { answers } = stubApi({ analytics: report({ totals, topLinks }) })
    renderDashboard()

    const first = await screen.findByRole('link', { name: 'first' })
    expect(first.getAttribute('href')).toBe('/links/a/analytics')
    expect(first.getAttribute('target')).toBeNull()
    expect(screen.getByRole('link', { name: 'second' }).getAttribute('href')).toBe('/links/x%2Fy%3Fz/analytics')
    answers.analytics = noAnswer
    fireEvent.click(first)
    expect(await screen.findByRole('heading', { level: 1, name: 'Link analytics' })).toBeTruthy()
    expect(window.location.pathname).toBe('/links/a/analytics')
  })

  it('shows no lists when this period is empty', async () => {
    stubApi({ analytics: report({ totals: { inRange: 0, allTime: 7 } }) })
    renderDashboard()

    await screen.findByText(NONE_IN_PERIOD)
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
  })
})

describe('chart and table', () => {
  const table = () => within(screen.getByRole('table', { hidden: true })) // inside a closed <details>
  const tableRows = () =>
    table().getAllByRole('row', { hidden: true }).slice(1).map((row) => [...row.children].map((cell) => cell.textContent))
  const series = (...dates: string[]) => dates.map((date, index) => ({ date, clicks: index }))
  const range = (interval: 'day' | 'week' | 'month') => ({ ...makeReport().range, interval })
  const PARTIAL = /can be partial/
  const CROWDED = /easier to read/

  it('shows a chart, and a table with one row per date, including days without clicks', async () => {
    stubApi({ analytics: report() })
    renderDashboard()

    await screen.findByTestId('chart')
    expect(screen.getByRole('heading', { level: 2, name: 'Clicks by day' })).toBeTruthy()
    expect(tableRows()).toEqual([
      [day('2026-12-23'), number(1000)],
      [day('2026-12-24'), '0'],
      [day('2026-12-25'), '200'],
    ])
    expect(screen.getByText('Show as table').tagName).toBe('SUMMARY')
    expect(table().getByText('Clicks by day').tagName).toBe('CAPTION')
    const headers = table().getAllByRole('columnheader', { hidden: true })
    expect(headers.map((header) => [header.textContent, header.getAttribute('scope')])).toEqual([
      ['Date', 'col'],
      ['Clicks', 'col'],
    ])
    expect(screen.queryByText(PARTIAL)).toBeNull()
    expect(screen.queryByText(CROWDED)).toBeNull()
  })

  it('names weeks by their first day, and says the first and last can be partial', async () => {
    stubApi({ analytics: report({ range: range('week'), series: series('2026-12-14', '2026-12-21') }) })
    renderDashboard()

    await screen.findByRole('heading', { level: 2, name: 'Clicks by week' })
    expect(tableRows()).toEqual([
      [`Week of ${day('2026-12-14')}`, '0'],
      [`Week of ${day('2026-12-21')}`, '1'],
    ])
    expect(screen.getByText(PARTIAL)).toBeTruthy()
  })

  it('names months by month and year, and says the first and last can be partial', async () => {
    stubApi({ analytics: report({ range: range('month'), series: series('2026-11-01', '2026-12-01') }) })
    renderDashboard()

    await screen.findByRole('heading', { level: 2, name: 'Clicks by month' })
    const month = (date: string) => day(date, { month: 'long', year: 'numeric' })
    expect(tableRows()).toEqual([[month('2026-11-01'), '0'], [month('2026-12-01'), '1']])
    expect(screen.getByText(PARTIAL)).toBeTruthy()
  })

  it('suggests grouping when a year is shown by day', async () => {
    const year = Array.from({ length: 365 }, (_, index) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10))
    stubApi({ analytics: report({ series: series(...year) }) })
    renderDashboard()

    expect(await screen.findByText(CROWDED)).toBeTruthy()
    expect(tableRows()).toHaveLength(365)
  })

  it('shows no chart when this period is empty', async () => {
    stubApi({ analytics: report({ totals: { inRange: 0, allTime: 7 } }) })
    renderDashboard()

    await screen.findByText(NONE_IN_PERIOD)
    expect(screen.queryByTestId('chart')).toBeNull()
    expect(screen.queryByRole('table', { hidden: true })).toBeNull()
  })
})

describe('controls', () => {
  const select = (label: string) => screen.getByRole<HTMLSelectElement>('combobox', { name: label })
  const choose = (label: string, value: string) => fireEvent.change(select(label), { target: { value } })
  const options = (label: string) => [...select(label).options].map((option) => option.textContent)
  const withClicks = (inRange: number) => report({ totals: { inRange, allTime: 5000 } })()

  it('offers four periods and three groupings', async () => {
    stubApi()
    renderDashboard()

    await heading()
    expect(options('Period')).toEqual(['Last 7 days', 'Last 30 days', 'Last 90 days', 'Last 365 days'])
    expect(select('Period').value).toBe('30')
    expect(options('Group by')).toEqual(['Day', 'Week', 'Month'])
    expect(select('Group by').value).toBe('day')
  })

  it("sends each choice and keeps the other control's value", async () => {
    stubTimeZone('Asia/Kolkata')
    const { queries } = stubApi({ analytics: report() })
    renderDashboard()

    await findTotals()
    choose('Period', '365')
    expect(queries().at(-1)).toEqual({ timeZone: 'Asia/Kolkata', days: '365', interval: 'day' })
    choose('Group by', 'month')
    expect(queries().at(-1)).toEqual({ timeZone: 'Asia/Kolkata', days: '365', interval: 'month' })
    choose('Period', '7')
    expect(queries().at(-1)).toEqual({ timeZone: 'Asia/Kolkata', days: '7', interval: 'month' })
    await findTotals()
  })

  it('stays on UTC for later requests once the time zone was refused', async () => {
    stubTimeZone('Mars/Olympus')
    const { queries } = stubApi({ analytics: (url) => (url.includes('Mars') ? zoneRefused() : report()()) })
    renderDashboard()

    await findTotals()
    choose('Period', '7')
    await findTotals()
    expect(queries().at(-1)).toMatchObject({ timeZone: 'UTC', days: '7' })
    expect(queries().filter((query) => query.timeZone !== 'UTC')).toHaveLength(2) // the two from StrictMode
    expect(screen.getByText(ZONE_NOTICE)).toBeTruthy()
  })

  it('removes the old numbers as soon as a control changes', async () => {
    const { answers } = stubApi({ analytics: report() })
    renderDashboard()

    await findTotals()
    answers.analytics = noAnswer
    choose('Period', '7')
    expect(screen.queryByText('All-time clicks')).toBeNull()
    expect(screen.queryByTestId('chart')).toBeNull()
    expect(status()).toBe('Loading analytics…')
  })

  describe.each([
    { outcome: 'success', late: () => withClicks(1) },
    { outcome: 'failure', late: failure(500, INTERNAL) },
  ])('a late $outcome from an older request', ({ late }) => {
    async function changePeriodWhileLoading() {
      const older = deferred()
      const newer = deferred()
      const analytics = (url: string) => (url.includes('days=30') ? older : newer).answer()
      const { requests } = stubApi({ analytics }, { ignoreAbort: true })
      renderDashboard()
      await heading()
      choose('Period', '7')
      expect(requests().at(-2)![1]?.signal?.aborted).toBe(true)
      return { older, newer }
    }

    it('is ignored while the newer one is loading', async () => {
      const { older, newer } = await changePeriodWhileLoading()

      await older.send(late())
      expect(status()).toBe('Loading analytics…')
      expect(screen.queryByRole('alert')).toBeNull()
      await newer.send(withClicks(2))
      expect(total('Clicks in this period')).toBe('2')
    })

    it('does not replace the newer report', async () => {
      const { older, newer } = await changePeriodWhileLoading()

      await newer.send(withClicks(2))
      await older.send(late())
      expect(total('Clicks in this period')).toBe('2')
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })

  it('repeats the same request on Refresh, but not while one is loading', async () => {
    const { answers, queries } = stubApi({ analytics: report() })
    renderDashboard()

    await findTotals()
    choose('Period', '90')
    await findTotals()
    const refreshed = deferred()
    answers.analytics = refreshed.answer
    const before = queries().length
    fireEvent.click(button('Refresh'))
    fireEvent.click(button('Refresh'))
    expect(queries()).toHaveLength(before + 1)
    expect(queries().at(-1)).toEqual(queries().at(-2))
    await refreshed.send(withClicks(77))
    expect(total('Clicks in this period')).toBe('77')
  })

  it("dims Refresh's label while loading, not its focus outline", async () => {
    const { answers } = stubApi({ analytics: report() })
    renderDashboard()

    await findTotals()
    answers.analytics = noAnswer
    fireEvent.click(button('Refresh'))

    const refresh = button('Refresh')
    expect(refresh.getAttribute('aria-disabled')).toBe('true')
    // Opacity would fade the outline too.
    expect(refresh.className).not.toContain('opacity')
    expect(refresh.className).toContain('aria-disabled:text-slate-400')
    expect(refresh.className).toContain('focus-visible:outline-blue-500')
  })

  it('cancels the request when the page is left', async () => {
    const { requests } = stubApi({ analytics: noAnswer })
    renderDashboard()

    await heading()
    expect(requests().at(-1)![1]?.signal?.aborted).toBe(false)
    fireEvent.click(screen.getByRole('link', { name: 'SnapURL-AI' }))
    await waitFor(() => expect(requests().at(-1)![1]?.signal?.aborted).toBe(true))
  })
})

describe('when the page cannot be downloaded', () => {
  afterEach(() => {
    vi.doUnmock('./DashboardPage.tsx')
    vi.resetModules()
  })

  it('says so, offers a reload and keeps the header', async () => {
    vi.resetModules()
    vi.doMock('./DashboardPage.tsx', () => {
      throw new TypeError('Failed to fetch dynamically imported module')
    })
    // Fresh copies, because lazy() remembers its first result.
    const { default: FreshApp } = await import('../App.tsx')
    const { SessionProvider: FreshProvider } = await import('../auth/SessionProvider.tsx')
    stubApi()
    renderDashboard(FreshApp, FreshProvider)

    // React can hold back the replacement of a loading message for a moment.
    const alert = within(await screen.findByRole('alert', undefined, { timeout: 3000 }))
    expect(alert.getByRole('heading', { level: 1, name: "This page didn't load" })).toBeTruthy()
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Reload page' })).toBeTruthy()
    const header = within(screen.getByRole('banner'))
    expect(header.getByRole('link', { name: 'My Links' })).toBeTruthy()
    expect(header.getByRole('button', { name: 'Log out on all devices' })).toBeTruthy()
  })
})
