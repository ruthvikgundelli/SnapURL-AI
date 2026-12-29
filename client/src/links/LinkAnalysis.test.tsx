import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnalysisView } from '../api.ts'
import { duration } from '../form-errors.ts'
import { LinkAnalysis } from './LinkAnalysis.tsx'

type Job = NonNullable<AnalysisView['analysis']>['job']
type Result = NonNullable<NonNullable<AnalysisView['analysis']>['result']>

const GENERIC = 'Something went wrong. Please try again.'
const NO_RESPONSE = 'Could not reach the server. Please try again.'
// What a server must never send, but might.
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/ai/analysis-service.ts:42'

const RESULT: Result = {
  summary: 'A page about running shoes.',
  category: 'product',
  topics: ['shoes', 'running'],
  analysedAt: '2026-12-29T10:00:00.000Z',
  url: 'https://example.com/a',
  isCurrent: true,
}
const EARLIER = { url: 'https://old.example/page', isCurrent: false }
const NEVER: AnalysisView = { enabled: true, analysis: null }
const view = (status: string, job: Partial<Job> = {}, result: Result | null = null): AnalysisView => ({
  enabled: true,
  analysis: {
    job: { status, errorCode: null, requestedAt: '2026-12-29T09:59:00.000Z', url: 'https://example.com/a', isCurrent: true, ...job },
    result,
  },
})
const failedView = (errorCode: string, job: Partial<Job> = {}, result: Result | null = null) =>
  view('failed', { errorCode, ...job }, result)

type Answer = () => Response | Promise<Response>
const ok = (body: AnalysisView): Answer => () => Response.json(body)
const failure = (status: number, error: string, retryAfter?: string): Answer => () =>
  Response.json({ error }, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const noAnswer = () => new Promise<Response>(() => {})

// Tests may change `get` and `post`. Like the real fetch, a cancelled request rejects, unless
// `ignoreAbort` lets its answer through late.
function stubApi(get: Answer, post: Answer = noAnswer, ignoreAbort = false) {
  const api = { get, post, calls: [] as { method: string; url: string; signal?: AbortSignal | null }[] }
  const fetchMock = (url: string, { method = 'GET', signal }: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      api.calls.push({ method, url, signal })
      if (!ignoreAbort) signal?.addEventListener('abort', () => reject(signal.reason))
      Promise.resolve((method === 'POST' ? api.post : api.get)()).then(resolve, reject)
    })
  vi.stubGlobal('fetch', vi.fn(fetchMock))
  return Object.assign(api, { methods: () => api.calls.map(({ method }) => method) })
}

// Lets `ms` pass, together with everything that was waiting for it.
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

async function show() {
  const onNotFound = vi.fn()
  const { unmount, container } = render(
    <StrictMode>
      <LinkAnalysis linkId="a/b" onNotFound={onNotFound} />
    </StrictMode>,
  )
  await pass()
  return { onNotFound, unmount, container }
}

const button = () => screen.queryByRole('button')
const status = () => screen.getByRole('status').textContent
// A real click focuses the button first; fireEvent.click doesn't.
function press(times = 1) {
  const pressed = button()!
  act(() => pressed.focus())
  for (let n = 0; n < times; n += 1) fireEvent.click(pressed)
  return pressed
}
const alert = () => screen.queryByRole('alert')?.textContent

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('duration', () => {
  it.each([
    [1, '1 second'],
    [59, '59 seconds'],
    [60, '1 minute'],
    [61, '2 minutes'],
    [3599, '60 minutes'],
    [3600, '1 hour'],
    [3601, '2 hours'],
    [86_400, '24 hours'],
  ])('writes %i seconds as "%s"', (seconds, text) => {
    expect(duration(seconds)).toBe(text)
  })
})

describe('reading', () => {
  it('says it is loading and offers nothing until the answer arrives', async () => {
    const api = stubApi(noAnswer)
    await show()
    expect(screen.getByRole('heading', { level: 2, name: 'Page analysis' })).toBeTruthy()
    expect(status()).toBe('Loading page analysis…')
    expect(button()).toBeNull()
    expect(new Set(api.calls.map(({ url }) => url))).toEqual(new Set(['/api/links/a%2Fb/analysis']))
    expect(api.methods()).not.toContain('POST')
  })

  it.each([
    { name: 'never analysed', body: NEVER, label: 'Analyse page', text: '' },
    { name: 'analysed before', body: view('succeeded', {}, RESULT), label: 'Analyse again', text: '' },
    { name: 'failed', body: failedView('page_unreachable'), label: 'Try again', text: "We couldn't reach the page." },
  ])('offers "$label" for a link that was $name, and tells where the text goes', async ({ body, label, text }) => {
    stubApi(ok(body))
    await show()
    expect(button()!.textContent).toBe(label)
    expect(button()!.getAttribute('aria-disabled')).toBe('false')
    expect(status()).toBe(text)
    expect(screen.getByText("The page's text is sent to Google Gemini.")).toBeTruthy()
  })

  it.each([
    ['page_refused', "The page didn't allow us to read it."],
    ['page_unsupported', "We couldn't find enough readable text on the page."],
    ['content_blocked', 'The AI service declined to analyse this page.'],
    ['ai_unavailable', 'The AI service had a problem.'],
    ['daily_limit', "Today's analyses for the whole app are used up. Try again after midnight UTC."],
    ['interrupted', "The analysis didn't finish."],
    ['toString', "The analysis didn't finish."],
  ])('explains the failure %s', async (code, text) => {
    stubApi(ok(failedView(code)))
    await show()
    expect(status()).toBe(text)
    expect(document.body.textContent).not.toContain(code)
  })

  it('shows the whole result', async () => {
    stubApi(ok(view('succeeded', {}, RESULT)))
    await show()
    expect(screen.getByText(RESULT.summary)).toBeTruthy()
    expect(screen.getByText('Category').nextElementSibling?.textContent).toBe('product')
    expect(screen.getByText('Topics').nextElementSibling?.textContent).toBe('shoes, running')
    expect(screen.getByText('AI-generated, may be wrong')).toBeTruthy()
    const time = document.querySelector('time')!
    expect(time.dateTime).toBe(RESULT.analysedAt)
    expect(time.textContent).toContain('2026')
    expect(screen.queryByText(/earlier destination/)).toBeNull()
  })

  it('leaves the topics out when there are none, and shows a category it does not know', async () => {
    stubApi(ok(view('succeeded', {}, { ...RESULT, topics: [], category: 'recipe' })))
    await show()
    expect(screen.queryByText('Topics')).toBeNull()
    expect(screen.getByText('recipe')).toBeTruthy()
  })

  it('shows HTML from the AI as text, and links as text', async () => {
    const summary = '<img src=x onerror=alert(1)> [Click](https://evil.example) https://evil.example'
    const topics = ['<b>bold</b>']
    stubApi(ok(view('succeeded', {}, { ...RESULT, summary, topics })))
    const { container } = await show()
    expect(screen.getByText(summary)).toBeTruthy()
    expect(screen.getByText(topics[0])).toBeTruthy()
    expect(container.querySelector('img, b, a')).toBeNull()
  })

  it('keeps the earlier result when a later analysis failed', async () => {
    stubApi(ok(failedView('ai_unavailable', {}, RESULT)))
    await show()
    expect(status()).toBe('The AI service had a problem.')
    expect(screen.getByText(RESULT.summary)).toBeTruthy()
  })

  it('does not break on a status it does not know', async () => {
    stubApi(ok(view('archived')))
    await show()
    expect(button()!.textContent).toBe('Analyse page')
    expect(status()).toBe('')
  })
})

describe('AI switched off', () => {
  it.each([
    { name: 'no analysis', analysis: null },
    { name: 'a result', analysis: view('succeeded', {}, RESULT).analysis },
    { name: 'a waiting job', analysis: view('queued').analysis },
    { name: 'a failed job', analysis: failedView('ai_unavailable').analysis },
  ])('says so, without a button, with $name', async ({ analysis }) => {
    const api = stubApi(ok({ enabled: false, analysis }))
    await show()
    expect(status()).toBe('AI analysis is not available.')
    expect(button()).toBeNull()
    expect(screen.queryByText(/Google Gemini/)).toBeNull()
    expect(screen.queryByText(RESULT.summary) !== null).toBe(analysis?.result != null)
    const asked = api.calls.length
    await pass(10_000)
    expect(api.calls).toHaveLength(asked)
  })
})

describe('a changed destination', () => {
  it('marks a result for the earlier one, shows its URL as text and offers the new one', async () => {
    stubApi(ok(view('succeeded', EARLIER, { ...RESULT, ...EARLIER })))
    const { container } = await show()
    expect(screen.getByText(/^This describes an earlier destination:/).textContent).toContain(EARLIER.url)
    expect(container.querySelector('a')).toBeNull()
    expect(button()!.textContent).toBe('Analyse new destination')
    expect(status()).toBe('')
  })

  it("does not give the earlier one's failure reason", async () => {
    stubApi(ok(failedView('page_unreachable', EARLIER)))
    await show()
    expect(status()).toBe("The earlier destination couldn't be analysed.")
    expect(button()!.textContent).toBe('Analyse new destination')
  })

  it('shows the reason when the new one failed, beside the marked earlier result', async () => {
    stubApi(ok(failedView('page_unreachable', {}, { ...RESULT, ...EARLIER })))
    await show()
    expect(status()).toBe("We couldn't reach the page.")
    expect(button()!.textContent).toBe('Try again')
    expect(within(screen.getByText(/^This describes an earlier/)).getByText(EARLIER.url)).toBeTruthy()
  })

  it('names the earlier one while it is being analysed', async () => {
    stubApi(ok(view('running', EARLIER)))
    await show()
    expect(screen.getByText('Analysing the earlier destination…')).toBeTruthy()
  })
})

describe('when reading fails', () => {
  it.each([
    { cause: 'a 500', answer: failure(500, INTERNAL), message: GENERIC },
    { cause: 'no connection', answer: networkFailure, message: NO_RESPONSE },
    { cause: 'an HTML page', answer: () => new Response('<h1>Bad gateway</h1>', { status: 502 }), message: GENERIC },
  ])('shows a safe message after $cause', async ({ answer, message }) => {
    stubApi(answer)
    const { onNotFound } = await show()
    expect(alert()).toBe(message)
    expect(status()).toBe('')
    expect(onNotFound).not.toHaveBeenCalled()
  })

  it('reports a missing link to the page', async () => {
    stubApi(failure(404, 'Link not found'))
    const { onNotFound } = await show()
    expect(onNotFound).toHaveBeenCalledTimes(1)
    expect(alert()).toBeUndefined()
  })
})

const PER_MINUTE = 'Too many requests, please try again later'
const PER_DAY = "You have used all of today's page analyses"

describe('requesting', () => {
  it.each([
    { name: 'never analysed', body: NEVER },
    { name: 'analysed before', body: view('succeeded', {}, RESULT) },
    { name: 'failed', body: failedView('interrupted') },
    { name: 'about an earlier destination', body: view('succeeded', EARLIER, { ...RESULT, ...EARLIER }) },
  ])('sends nothing until the button is pressed, then one POST even for a double click ($name)', async ({ body }) => {
    const api = stubApi(ok(body))
    await show()
    await pass(10_000)
    expect(api.methods()).not.toContain('POST')
    press(2)
    await pass()
    expect(api.methods().filter((method) => method === 'POST')).toHaveLength(1)
    expect(api.calls.at(-1)!.url).toBe('/api/links/a%2Fb/analysis')
    expect(button()!.textContent).toBe('Analysing…')
    expect(button()!.getAttribute('aria-disabled')).toBe('true')
    expect(status()).toBe('')
  })

  it('keeps the earlier result on the page while a new one is requested', async () => {
    stubApi(ok(view('succeeded', {}, RESULT)))
    await show()
    press()
    await pass()
    expect(screen.getByText(RESULT.summary)).toBeTruthy()
  })

  // Both limits answer 429, and either can have a short or a long wait. Only the text tells them apart.
  it.each([
    [PER_MINUTE, '40', `${PER_MINUTE}. Try again in about 40 seconds.`],
    [PER_MINUTE, '28800', `${PER_MINUTE}. Try again in about 8 hours.`],
    [PER_MINUTE, undefined, PER_MINUTE],
    [PER_DAY, '40', `${PER_DAY}. The limit resets in about 40 seconds.`],
    [PER_DAY, '28800', `${PER_DAY}. The limit resets in about 8 hours.`],
    [PER_DAY, undefined, PER_DAY],
    ['Another limit', '40', 'Another limit. Try again in about 40 seconds.'],
  ])('explains a 429 with "%s" and Retry-After %s', async (error, retryAfter, message) => {
    stubApi(ok(NEVER), failure(429, error, retryAfter))
    await show()
    press()
    await pass()
    expect(alert()).toBe(message)
  })

  it.each([
    { cause: 'a 503', post: failure(503, 'Analysis is not available right now'), message: 'Analysis is not available right now' },
    { cause: 'a 500', post: failure(500, INTERNAL), message: GENERIC },
    { cause: 'no connection', post: networkFailure, message: NO_RESPONSE },
  ])('shows a safe message after $cause, keeps the result and focus, and can be pressed again', async ({ post, message }) => {
    const api = stubApi(ok(view('succeeded', {}, RESULT)), post)
    await show()
    const pressed = press()
    await pass()
    expect(alert()).toBe(message)
    expect(status()).toBe('')
    expect(screen.getByText(RESULT.summary)).toBeTruthy()
    expect(button()).toBe(pressed)
    expect(document.activeElement).toBe(pressed)
    expect(pressed.textContent).toBe('Analyse again')

    api.post = noAnswer
    press()
    await pass()
    expect(api.methods().filter((method) => method === 'POST')).toHaveLength(2)
    expect(alert()).toBeUndefined()
  })

  it('shows only the new error, not an old failure beside it', async () => {
    stubApi(ok(failedView('page_unreachable')), networkFailure)
    await show()
    press()
    await pass()
    expect(alert()).toBe(NO_RESPONSE)
    expect(status()).toBe('')
    expect(button()!.textContent).toBe('Try again')
  })

  it('reports a link that was deleted in the meantime', async () => {
    stubApi(ok(NEVER), failure(404, 'Link not found'))
    const { onNotFound } = await show()
    press()
    await pass()
    expect(onNotFound).toHaveBeenCalledTimes(1)
    expect(alert()).toBeUndefined()
  })
})

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (body: AnalysisView) => void
  const response = new Promise<Response>((resolve) => (send = (body) => resolve(Response.json(body))))
  return { answer: () => response, send }
}

describe('following a job', () => {
  it('waits two seconds after each answer, through queued, running and a retry, then shows the result', async () => {
    const api = stubApi(ok(NEVER), ok(view('queued')))
    await show()
    const pressed = press()
    api.get = ok(view('queued'))
    await pass()
    let asked = api.calls.length
    for (const next of ['running', 'queued', 'running']) {
      api.get = ok(view(next))
      await pass(1999)
      expect(api.calls).toHaveLength(asked)
      await pass(1)
      expect(api.calls).toHaveLength(++asked)
      expect(pressed.textContent).toBe('Analysing…')
      expect(status()).toBe('')
    }
    api.get = ok(view('succeeded', {}, RESULT))
    await pass(2000)
    expect(status()).toBe('Analysis finished.')
    expect(screen.getByText(RESULT.summary)).toBeTruthy()
    expect(button()).toBe(pressed)
    expect(document.activeElement).toBe(pressed)
    expect(pressed.textContent).toBe('Analyse again')
    expect(pressed.getAttribute('aria-disabled')).toBe('false')

    asked = api.calls.length
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)
    expect(api.methods().filter((method) => method === 'POST')).toHaveLength(1)
  })

  it('announces a job that is already finished at the first read after the click', async () => {
    const api = stubApi(ok(view('succeeded', {}, RESULT)), ok(view('queued', {}, RESULT)))
    await show()
    expect(status()).toBe('')
    press()
    await pass()
    expect(api.methods().at(-1)).toBe('GET')
    expect(status()).toBe('Analysis finished.')
  })

  it('follows a job that was already active, then stops when it fails', async () => {
    const api = stubApi(ok(view('running', {}, RESULT)))
    await show()
    expect(button()!.textContent).toBe('Analysing…')
    expect(screen.getByText(RESULT.summary)).toBeTruthy()
    api.get = ok(failedView('page_refused', {}, RESULT))
    await pass(2000)
    expect(status()).toBe("The page didn't allow us to read it.")
    const asked = api.calls.length
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)
    expect(api.methods()).not.toContain('POST')
  })

  it('never asks again before the last answer has arrived', async () => {
    const slow = deferred()
    const api = stubApi(ok(view('running')))
    await show()
    api.get = slow.answer
    await pass(2000)
    const asked = api.calls.length
    await pass(30_000)
    expect(api.calls).toHaveLength(asked)
    slow.send(view('running'))
    await pass(1999)
    expect(api.calls).toHaveLength(asked)
    await pass(1)
    expect(api.calls).toHaveLength(asked + 1)
  })

  it('stops after two minutes, and "Check again" reads for two more without a new request', async () => {
    const api = stubApi(ok(view('running')))
    await show()
    await pass(118_000)
    expect(button()!.textContent).toBe('Analysing…')
    await pass(4000)
    expect(button()!.textContent).toBe('Check again')
    expect(button()!.getAttribute('aria-disabled')).toBe('false')
    expect(status()).toBe('This is taking longer than usual.')
    const asked = api.calls.length
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)

    const pressed = press(2)
    await pass()
    expect(api.calls).toHaveLength(asked + 1)
    expect(pressed.textContent).toBe('Analysing…')
    expect(status()).toBe('')
    await pass(4000)
    expect(api.calls).toHaveLength(asked + 3)
    expect(api.methods()).not.toContain('POST')
    api.get = ok(view('succeeded', {}, RESULT))
    await pass(2000)
    expect(status()).toBe('Analysis finished.')
    expect(document.activeElement).toBe(pressed)
  })

  it('stops when a read fails, and "Check again" continues', async () => {
    const api = stubApi(ok(view('running', {}, RESULT)))
    await show()
    api.get = networkFailure
    await pass(2000)
    expect(alert()).toBe(NO_RESPONSE)
    expect(status()).toBe('')
    expect(button()!.textContent).toBe('Check again')
    expect(screen.getByText(RESULT.summary)).toBeTruthy()
    const asked = api.calls.length
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)

    api.get = ok(view('running'))
    press()
    await pass(2000)
    expect(alert()).toBeUndefined()
    expect(api.calls).toHaveLength(asked + 2)
    expect(api.methods()).not.toContain('POST')
  })

  it('offers "Check again" when the first read fails, and keeps focus on it', async () => {
    const api = stubApi(failure(500, INTERNAL))
    await show()
    const pressed = press()
    expect(pressed.textContent).toBe('Loading…')
    await pass()
    expect(pressed.textContent).toBe('Check again')
    expect(alert()).toBe(GENERIC)
    api.get = ok(NEVER)
    press()
    await pass()
    expect(button()).toBe(pressed)
    expect(document.activeElement).toBe(pressed)
    expect(pressed.textContent).toBe('Analyse page')
    expect(api.methods()).not.toContain('POST')
  })

  it('stops when AI is switched off', async () => {
    const api = stubApi(ok(view('running')))
    await show()
    api.get = ok({ ...view('running'), enabled: false })
    await pass(2000)
    const asked = api.calls.length
    expect(status()).toBe('AI analysis is not available.')
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)
  })

  it('stops when the link is gone', async () => {
    const api = stubApi(ok(view('running')))
    const { onNotFound } = await show()
    api.get = failure(404, 'Link not found')
    await pass(2000)
    expect(onNotFound).toHaveBeenCalledTimes(1)
    const asked = api.calls.length
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)
  })

  it('stops between two reads when the page is left', async () => {
    const api = stubApi(ok(view('running')))
    const { unmount } = await show()
    const asked = api.calls.length
    await pass(1000)
    unmount()
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)
  })

  it.each(['answer', '404'])('cancels a read when the page is left, and ignores a late %s', async (late) => {
    const slow = deferred()
    const api = stubApi(ok(view('running')), noAnswer, true)
    const { unmount, onNotFound } = await show()
    api.get = late === '404' ? () => slow.answer().then(failure(404, 'Link not found')) : slow.answer
    await pass(2000)
    const asked = api.calls.length
    unmount()
    expect(api.calls.at(-1)!.signal!.aborted).toBe(true)
    slow.send(view('running'))
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)
    expect(onNotFound).not.toHaveBeenCalled()
  })

  it('does not start following when a POST is answered after the page is left', async () => {
    const slow = deferred()
    const api = stubApi(ok(NEVER), slow.answer)
    const { unmount } = await show()
    press()
    unmount()
    const asked = api.calls.length
    slow.send(view('queued'))
    await pass(60_000)
    expect(api.calls).toHaveLength(asked)
  })
})
