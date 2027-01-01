import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Issue, Profile, ProfileLink } from '../api.ts'
import App from '../App.tsx'
import { SessionProvider } from '../auth/SessionProvider.tsx'

const ALICE: Profile = { username: 'alice', displayName: 'Alice', bio: 'I run.', isPublic: true }
const BOB: Profile = { username: 'bob', displayName: 'Bob', bio: null, isPublic: false }
// Not the origin of the page, which is localhost.
const APP_ORIGIN = 'https://snapurl.example'

const GENERIC = 'Something went wrong. Please try again.'
const NO_RESPONSE = 'Could not reach the server. Please try again.'
const TAKEN = 'This username is already taken'
const TOO_MANY = 'Too many requests, please try again later'
const CHANGED = 'Your profile was changed in another tab or device. Check the fields and save again.'
const OLD_ADDRESS = 'Your old address will stop working. It stays reserved for you.'
// What a server must never send, but might.
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/profiles/profile-service.ts:42'

type Answer = () => Response | Promise<Response>
type Put = { sentAs: string; body: Profile & { basedOn: { userId: string; profile: Profile | null } } }

// The server's side. `cookie` is the account that the whole browser is logged in to.
let cookie: string | null
let profiles: Record<string, Profile | null>
let links: ProfileLink[]
let puts: Put[]
let gets: number
let sessionChecks: number
let nextGet: Answer | null // replaces the next answer only
let nextPut: Answer | null
let beforePut: () => void // something that happens just before the next PUT arrives

const failure = (status: number, error: string, headers: Record<string, string> = {}) => () =>
  Response.json({ error }, { status, headers })
const invalid = (...issues: Issue[]) => () => Response.json({ error: 'Invalid request body', issues }, { status: 400 })
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const noAnswer = () => new Promise<Response>(() => {})
const loggedOut = failure(401, 'Authentication required')

const ownProfile = () => {
  const profile = profiles[cookie!] ?? null
  return Response.json({ userId: cookie, profile, profileUrl: profile && `${APP_ORIGIN}/u/${profile.username}`, links })
}

// The rules of PUT /api/profile, without its validation.
function save(init: RequestInit) {
  const body = JSON.parse(String(init.body)) as Put['body']
  puts.push({ sentAs: cookie!, body })
  const answer = nextPut
  nextPut = null
  if (answer) return answer()
  const { basedOn, ...profile } = body
  const same = JSON.stringify(basedOn.profile) === JSON.stringify(profiles[cookie!] ?? null)
  if (basedOn.userId !== cookie || !same) return failure(412, 'Your profile has changed. Load it again before saving.')()
  profiles[cookie] = {
    username: profile.username.trim().toLowerCase(),
    displayName: profile.displayName?.trim() || null,
    bio: profile.bio?.trim() || null,
    isPublic: profile.isPublic,
  }
  return ownProfile()
}

function answerFor(url: string, init: RequestInit) {
  if (url === '/api/links') return Response.json({ links: [], nextCursor: null })
  if (url === '/api/auth/me') sessionChecks++
  if (init.method === 'PUT') {
    const happens = beforePut
    beforePut = () => {}
    happens()
  }
  if (cookie === null) return loggedOut()
  if (url === '/api/auth/me') {
    return Response.json({ user: { id: cookie, email: `${cookie}@example.com`, name: null, createdAt: '2026-12-01T00:00:00.000Z' } })
  }
  if (init.method === 'PUT') return save(init)
  gets++
  const answer = nextGet
  nextGet = null
  return answer ? answer() : ownProfile()
}

beforeEach(() => {
  cookie = 'alice-id'
  profiles = { 'alice-id': { ...ALICE }, 'bob-id': { ...BOB } }
  links = []
  puts = []
  gets = 0
  sessionChecks = 0
  nextGet = null
  nextPut = null
  beforePut = () => {}
  // Like the real fetch, it rejects when the request is aborted.
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string, init: RequestInit = {}) =>
        new Promise<Response>((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
          Promise.resolve(answerFor(url, init)).then(resolve, reject)
        }),
    ),
  )
})

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  return { answer: () => response, send: (value: Response) => act(async () => send(value)) }
}

const username = () => screen.getByLabelText<HTMLInputElement>('Username')
const displayName = () => screen.getByLabelText<HTMLInputElement>('Display name (optional)')
const bio = () => screen.getByLabelText<HTMLTextAreaElement>('Bio (optional)')
const isPublic = () => screen.getByLabelText<HTMLInputElement>('Make my profile public')
const values = () => [username().value, displayName().value, bio().value, isPublic().checked]
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })
const main = () => within(screen.getByRole('main'))
const saveButton = () => main().getByRole<HTMLButtonElement>('button', { name: /^(Save|Saving…|Saved)$/ })
const pressSave = () => fireEvent.click(saveButton())
const saved = () => screen.findByText('Profile saved.')
const alertText = async () => (await screen.findByRole('alert')).textContent
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })

// StrictMode runs effects twice, as in development.
const renderPage = (path = '/profile') =>
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </StrictMode>,
  )
async function openPage() {
  renderPage()
  await screen.findByLabelText('Username')
}

describe('loading', () => {
  it('announces that it is loading, without a form', async () => {
    const page = deferred()
    const respond = vi.mocked(fetch).getMockImplementation()!
    // A copy each time, because StrictMode loads twice and a body can be read only once.
    const load = async () => (await page.answer()).clone()
    vi.mocked(fetch).mockImplementation((url, init) => (url === '/api/profile' ? load() : respond(url, init)))
    renderPage()

    expect((await screen.findByText('Loading your profile…')).getAttribute('role')).toBe('status')
    expect(screen.queryByLabelText('Username')).toBeNull()
    await page.send(ownProfile())
    expect(username().value).toBe('alice')
    expect(screen.queryByText('Loading your profile…')).toBeNull()
  })

  // VoiceOver says nothing when the region and its text appear together.
  describe('the loading message', () => {
    afterEach(() => {
      vi.restoreAllMocks()
      vi.useRealTimers()
    })

    // Opens the page from My Links, so the clock stands still from the moment it starts loading.
    const startLoading = async () => {
      const page = deferred()
      const view = renderPage('/links')
      const link = await within(screen.getByRole('banner')).findByRole('link', { name: 'Profile' })
      const respond = vi.mocked(fetch).getMockImplementation()!
      const load = vi.fn(async () => (await page.answer()).clone())
      vi.mocked(fetch).mockImplementation((url, init) => (url === '/api/profile' ? load() : respond(url, init)))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const started = vi.spyOn(globalThis, 'setTimeout')
      const cancelled = vi.spyOn(globalThis, 'clearTimeout')
      fireEvent.click(link)
      // Not vi.getTimerCount(), because jsdom has timers of its own.
      const pending = () =>
        started.mock.results.filter(
          ({ value }, i) => started.mock.calls[i][1] === 250 && !cancelled.mock.calls.some(([timer]) => timer === value),
        ).length
      return { page, view, load, pending }
    }
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const message = () => screen.queryByText('Loading your profile…')

    it('comes after 250 ms, in a status region that was there before', async () => {
      const { page, load } = await startLoading()
      const region = main().getByRole('status')

      expect(load).toHaveBeenCalled() // the request doesn't wait for the message
      await wait(249)
      expect(region.textContent).toBe('')
      await wait(1)
      expect(message()).toBe(region)
      await page.send(ownProfile())
      await wait(0)
      expect(username().value).toBe('alice')
      expect(message()).toBeNull()
    })

    it.each<[string, () => Response, () => HTMLElement]>([
      ['loads', () => ownProfile(), username],
      ['fails', () => failure(500, INTERNAL)(), () => screen.getByRole('alert')],
    ])('never comes when the page %s sooner', async (_name, answer, result) => {
      const { page, pending } = await startLoading()
      expect(pending()).toBe(1)
      await wait(200)
      await page.send(answer())
      await wait(0)

      expect(result()).toBeTruthy()
      expect(message()).toBeNull()
      expect(pending()).toBe(0)
      await wait(1000)
      expect(message()).toBeNull()
    })

    it('leaves no timer behind when the page is removed', async () => {
      const { view, pending } = await startLoading()
      expect(pending()).toBe(1)
      view.unmount()

      expect(pending()).toBe(0)
    })
  })

  it('starts empty and private without a profile, and shows no address', async () => {
    profiles['alice-id'] = null
    await openPage()

    expect(values()).toEqual(['', '', '', false])
    expect(screen.queryByText('Your address')).toBeNull()
    expect(main().queryByRole('button', { name: /Copy/ })).toBeNull()
  })

  it('fills in a saved profile, with nulls as empty fields', async () => {
    profiles['alice-id'] = { ...ALICE, displayName: null }
    await openPage()

    expect(values()).toEqual(['alice', '', 'I run.', true])
  })

  it('sends a logged-out visitor to login', async () => {
    cookie = null
    renderPage()

    expect(await screen.findByRole('heading', { level: 1, name: 'Log in' })).toBeTruthy()
    expect(gets).toBe(0)
  })

  it('goes to login when the session has ended since the page was opened', async () => {
    renderPage('/links')
    const link = await within(screen.getByRole('banner')).findByRole('link', { name: 'Profile' })
    cookie = null
    fireEvent.click(link)

    expect(await screen.findByRole('heading', { level: 1, name: 'Log in' })).toBeTruthy()
  })

  describe('when it fails', () => {
    // Every load fails until the test says otherwise. StrictMode loads twice.
    let fails: Answer | null
    beforeEach(() => {
      const respond = vi.mocked(fetch).getMockImplementation()!
      vi.mocked(fetch).mockImplementation((url, init) => (url === '/api/profile' && fails ? Promise.resolve(fails()) : respond(url, init)))
    })

    it.each<[string, Answer, string]>([
      ['no connection', networkFailure, NO_RESPONSE],
      ['a 429', failure(429, TOO_MANY, { 'Retry-After': '5' }), `${TOO_MANY}. Try again in about 5 seconds.`],
      ['a 500', failure(500, INTERNAL), GENERIC],
      ['an HTML page', () => new Response('<h1>Bad gateway</h1>', { status: 502 }), GENERIC],
    ])('shows a safe message for %s, and no form', async (_name, answer, message) => {
      fails = answer
      renderPage()

      expect(await alertText()).toBe(message)
      expect(screen.queryByLabelText('Username')).toBeNull()
      expect(screen.queryByText('Loading your profile…')).toBeNull()
      expect(document.body.textContent).not.toContain('Prisma')
    })

    it('keeps Retry focused while loading, then moves to the username', async () => {
      fails = networkFailure
      renderPage()
      const retry = await screen.findByRole('button', { name: 'Retry' })
      const next = deferred()
      fails = next.answer
      act(() => retry.focus())
      fireEvent.click(retry)
      fireEvent.click(retry) // ignored

      expect(document.activeElement).toBe(retry)
      expect(retry.textContent).toBe('Loading…')
      expect(retry.getAttribute('aria-disabled')).toBe('true')
      expect(screen.queryByRole('alert')).toBeNull()
      const calls = vi.mocked(fetch).mock.calls.length
      await next.send(ownProfile())
      expect(document.activeElement).toBe(username())
      expect(vi.mocked(fetch).mock.calls.length).toBe(calls)
    })

    it('leaves focus alone after a retry when the user has moved it', async () => {
      fails = networkFailure
      renderPage()
      const next = deferred()
      const retry = await screen.findByRole('button', { name: 'Retry' })
      fails = next.answer
      act(() => retry.focus())
      fireEvent.click(retry)
      const elsewhere = within(screen.getByRole('banner')).getByRole('link', { name: 'Dashboard' })
      act(() => elsewhere.focus())
      await next.send(ownProfile())

      expect(document.activeElement).toBe(elsewhere)
    })

    it('can fail again', async () => {
      fails = networkFailure
      renderPage()
      fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))

      expect(await alertText()).toBe(NO_RESPONSE)
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    })
  })
})

describe('saving', () => {
  it('sends exactly the form and what it was based on', async () => {
    await openPage()
    type(username(), 'alicia')
    type(displayName(), '')
    type(bio(), 'One\nTwo')
    fireEvent.click(isPublic())
    pressSave()
    await saved()

    expect(puts).toEqual([
      {
        sentAs: 'alice-id',
        body: {
          username: 'alicia',
          displayName: '',
          bio: 'One\nTwo',
          isPublic: false,
          basedOn: { userId: 'alice-id', profile: ALICE },
        },
      },
    ])
  })

  it('makes a first save, based on no profile', async () => {
    profiles['alice-id'] = null
    await openPage()
    type(username(), 'alice')
    pressSave()
    await saved()

    expect(puts[0].body.basedOn).toEqual({ userId: 'alice-id', profile: null })
    expect(profiles['alice-id']).toEqual({ username: 'alice', displayName: null, bio: null, isPublic: false })
  })

  it('shows what the server stored', async () => {
    await openPage()
    type(username(), '  ALICIA ')
    type(displayName(), '   ')
    pressSave()
    await saved()

    expect(values()).toEqual(['alicia', '', 'I run.', true])
    expect(main().getByText(`${APP_ORIGIN}/u/alicia`)).toBeTruthy()
  })

  it('saves again after a save, based on the newer profile', async () => {
    await openPage()
    type(bio(), 'One')
    pressSave()
    await saved()
    type(bio(), 'Two')
    pressSave()

    await waitFor(() => expect(profiles['alice-id']!.bio).toBe('Two'))
    expect(puts.map(({ body }) => body.basedOn.profile?.bio)).toEqual(['I run.', 'One'])
  })

  it('sends once for a double click, and keeps the button focused', async () => {
    await openPage()
    const answer = deferred()
    nextPut = answer.answer
    const button = saveButton()
    act(() => button.focus())
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(puts).toHaveLength(1))
    fireEvent.click(button)
    fireEvent.submit(button.form!) // Enter in a field

    expect(button.textContent).toBe('Saving…')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.disabled).toBe(false) // a disabled button would lose focus
    await answer.send(ownProfile())
    await saved()
    expect(puts).toHaveLength(1)
    expect(document.activeElement).toBe(button)
    expect(button.textContent).toBe('Saved')
  })

  // Browsers number quick repeated clicks in event.detail: 1, then 2 for the second click of a double click.
  describe('a double click', () => {
    it.each(['while the profile is checked', 'while the save is sent', 'after the save was answered'])(
      'saves once when the second click comes %s',
      async (moment) => {
        await openPage()
        const answer = deferred()
        if (moment === 'while the profile is checked') nextGet = answer.answer
        if (moment === 'while the save is sent') nextPut = answer.answer
        fireEvent.click(saveButton(), { detail: 1 })
        if (moment === 'after the save was answered') await saved()
        else await waitFor(() => expect([nextGet, nextPut]).toEqual([null, null])) // the request has arrived
        fireEvent.click(saveButton(), { detail: 2 })
        await answer.send(ownProfile())
        await saved()
        await settle()

        expect(puts).toHaveLength(1)
      },
    )

    it('leaves a later click, Enter and Space working', async () => {
      await openPage()
      // Enter in a field and Space on the button both make the browser click the button, with detail 0.
      for (const [count, detail] of [[1, 1], [2, 1], [3, 0], [4, 0]]) {
        fireEvent.click(saveButton(), { detail })
        await saved()
        expect(puts).toHaveLength(count)
      }
    })

    // jsdom doesn't carry out the default action of mousedown, so this does what a browser does unless
    // it is prevented: focus the nearest focusable element, or nothing. Returns false when prevented,
    // which also means that no text is selected.
    const press = (target: Element, detail: number) => {
      const allowed = fireEvent.mouseDown(target, { detail })
      const focusable = target.closest<HTMLElement>('a[href], button, input, textarea, [tabindex]')
      if (allowed) act(() => (focusable ? focusable.focus() : (document.activeElement as HTMLElement).blur()))
      fireEvent.mouseUp(target, { detail })
      fireEvent.click(target, { detail })
      return allowed
    }
    const hint = () => screen.getByText('Up to 300 characters. Line breaks are kept.')
    const copy = () => main().getByRole('button', { name: /^Copy/ })

    it.each(['while the profile is checked', 'while the save is sent', 'after the save was answered'])(
      'keeps Save focused when a message disappears and the second click lands beside it %s',
      async (moment) => {
        await openPage()
        nextPut = failure(409, TAKEN)
        press(saveButton(), 1)
        await screen.findByText(TAKEN)
        expect(document.activeElement).toBe(username())
        puts = []
        const answer = deferred()
        if (moment === 'while the profile is checked') nextGet = answer.answer
        if (moment === 'while the save is sent') nextPut = answer.answer
        press(saveButton(), 1)
        expect(screen.queryByText(TAKEN)).toBeNull() // this moves Save up
        if (moment === 'after the save was answered') await saved()
        else await waitFor(() => expect([nextGet, nextPut]).toEqual([null, null])) // the request has arrived

        expect(press(saveButton().form!, 2)).toBe(false)
        expect(document.activeElement).toBe(saveButton())
        await answer.send(ownProfile())
        await saved()
        await settle()
        expect(puts).toHaveLength(1)
        expect(document.activeElement).toBe(saveButton())
      },
    )

    it('leaves focus on the field when its error appears between the clicks', async () => {
      await openPage()
      nextPut = failure(409, TAKEN)
      press(saveButton(), 1)
      await screen.findByText(TAKEN) // this moves Save down
      press(saveButton().form!, 2)

      expect(document.activeElement).toBe(username())
    })

    it('keeps Save focused for a third click too', async () => {
      await openPage()
      press(saveButton(), 1)
      press(saveButton(), 2)
      await saved()

      expect(press(saveButton().form!, 3)).toBe(false)
      expect(document.activeElement).toBe(saveButton())
    })

    // The layout moves between the clicks, so the second one can land on any control.
    describe.each(['errors appear and move Save down', 'an error disappears and moves Save up'])('when %s', (direction) => {
      const writeText = vi.fn(async () => {})
      beforeEach(() => {
        writeText.mockClear()
        vi.stubGlobal('navigator', { clipboard: { writeText } })
        links = [{ title: 'My blog', shortUrl: 'http://localhost:5050/blog', destination: null }]
      })

      // Everything up to the second click. Returns what has the focus then.
      const firstClick = async () => {
        await openPage()
        const errors = invalid(
          { path: 'username', message: 'Reserved' },
          { path: 'displayName', message: 'Too long' },
          { path: 'bio', message: 'No tabs' },
        )
        nextPut = errors
        press(saveButton(), 1)
        await screen.findByText('No tabs')
        if (direction.startsWith('errors appear')) return username()
        press(saveButton(), 1)
        await saved()
        expect(screen.queryByText('No tabs')).toBeNull()
        return saveButton()
      }

      it.each<[string, () => HTMLElement]>([
        ['the public checkbox', isPublic],
        ['the label of the checkbox', () => screen.getByText('Make my profile public')],
        ['Copy', copy],
        ['a link', () => screen.getByRole('link', { name: 'My blog' })],
        ['the bio', bio],
        ['the label of a field', () => screen.getByText('Display name (optional)')],
      ])('the second click does nothing to %s', async (_name, target) => {
        const focused = await firstClick()
        const sent = puts.length
        const clicked = vi.fn((event: Event) => event.preventDefault())
        target().addEventListener('click', clicked)
        press(target(), 2)
        await settle()

        expect(clicked).not.toHaveBeenCalled()
        expect(isPublic().checked).toBe(true)
        expect(writeText).not.toHaveBeenCalled()
        expect(document.activeElement).toBe(focused)
        expect(puts).toHaveLength(sent)
      })

      it('later clicks work', async () => {
        await firstClick()
        press(isPublic(), 2)
        press(isPublic(), 1)
        expect(isPublic().checked).toBe(false)
        press(isPublic(), 2) // the second click of a double click on the checkbox
        expect(isPublic().checked).toBe(true)
        press(copy(), 1)
        await main().findByText('Copied')
        const sent = puts.length
        press(saveButton(), 1)
        await waitFor(() => expect(puts).toHaveLength(sent + 1))
        await saved()
      })

      it('ignores a third click too', async () => {
        await firstClick()
        press(saveButton().form!, 2)
        press(isPublic(), 3)
        expect(isPublic().checked).toBe(true)
        press(isPublic(), 1)
        expect(isPublic().checked).toBe(false)
      })

      // Then the browser sends no click, and nothing may be left over for the next one.
      it.each([['the mouse', 1], ['the keyboard', 0]])(
        'the checkbox works with %s when the second press was released outside the window',
        async (_name, detail) => {
          await firstClick()
          fireEvent.mouseDown(isPublic(), { detail: 2 })
          fireEvent.click(isPublic(), { detail })

          expect(isPublic().checked).toBe(false)
        },
      )
    })

    // The double click starts on the target, so it is not about Save, even if Save has the focus.
    it.each<[string, () => HTMLElement]>([
      ['text', hint],
      ['the bio', bio],
      ['another button', copy],
      ['the checkbox', isPublic],
    ])('on %s works normally while Save has the focus', async (_name, target) => {
      await openPage()
      press(saveButton(), 1)
      await saved()

      expect(press(target(), 1)).toBe(true)
      act(() => saveButton().focus())
      expect(press(target(), 2)).toBe(true)
      expect(document.activeElement).not.toBe(saveButton())
      expect(isPublic().checked).toBe(true) // the checkbox was toggled twice, the others not at all
    })

    it.each<[string, () => HTMLElement]>([
      ['text', hint],
      ['the bio', bio],
      ['another button', copy],
      ['the checkbox', isPublic],
    ])('leaves the next single click on %s alone', async (_name, target) => {
      await openPage()
      press(saveButton(), 1)
      await saved()

      expect(press(target(), 1)).toBe(true)
      expect(document.activeElement).not.toBe(saveButton())
    })
  })

  it.each(['check', 'save'])('keeps what is typed during the %s request', async (request) => {
    await openPage()
    const answer = deferred()
    if (request === 'check') nextGet = answer.answer
    else nextPut = answer.answer
    type(bio(), 'Sent')
    pressSave()
    await waitFor(() => expect([nextGet, nextPut]).toEqual([null, null])) // the request has arrived
    type(displayName(), 'Typed later')
    type(bio(), 'Sent, and more')
    if (request === 'save') profiles['alice-id'] = { ...ALICE, bio: 'Sent' }
    await answer.send(ownProfile())
    await saved()

    expect(puts[0].body).toMatchObject({ displayName: 'Alice', bio: 'Sent' })
    expect([displayName().value, bio().value]).toEqual(['Typed later', 'Sent, and more'])
    pressSave()
    await waitFor(() => expect(profiles['alice-id']).toMatchObject({ displayName: 'Typed later', bio: 'Sent, and more' }))
  })

  it('sends nothing when the user leaves before the profile is checked', async () => {
    await openPage()
    const answer = deferred()
    nextGet = answer.answer
    pressSave()
    fireEvent.click(within(screen.getByRole('banner')).getByRole('link', { name: 'My Links' }))
    await screen.findByRole('heading', { level: 1, name: 'My Links' })
    await answer.send(ownProfile())
    await settle()

    expect(puts).toEqual([])
  })

  it('announces success politely, and removes it when saving again', async () => {
    await openPage()
    pressSave()
    expect((await saved()).closest('[role="status"]')).toBeTruthy()
    nextGet = noAnswer
    pressSave()

    expect(screen.queryByText('Profile saved.')).toBeNull()
  })

  describe('the label of Save', () => {
    const label = () => saveButton().textContent

    it('says Saved after the first save and after later ones', async () => {
      profiles['alice-id'] = null
      await openPage()
      type(username(), ' ALICE ') // the server stores another spelling
      expect(label()).toBe('Save')
      for (const count of [1, 2, 3]) {
        const answer = deferred()
        nextGet = answer.answer
        pressSave()
        expect(label()).toBe('Saving…')
        await answer.send(ownProfile())
        await saved()
        expect(label()).toBe('Saved')
        expect(puts).toHaveLength(count)
      }
    })

    it.each<[string, () => void]>([
      ['username', () => type(username(), 'alicia')],
      ['display name', () => type(displayName(), 'Alicia')],
      ['bio', () => type(bio(), '')],
      ['checkbox', () => fireEvent.click(isPublic())],
    ])('says Save again after an edit of the %s, and Saved once that is saved', async (_name, edit) => {
      await openPage()
      pressSave()
      await saved()
      edit()

      expect(label()).toBe('Save')
      pressSave()
      await waitFor(() => expect(label()).toBe('Saved'))
      expect(puts).toHaveLength(2)
    })

    it('says Save when something was typed during the save', async () => {
      await openPage()
      const answer = deferred()
      nextPut = answer.answer
      pressSave()
      await waitFor(() => expect(puts).toHaveLength(1))
      type(bio(), 'Typed later')
      await answer.send(ownProfile())
      await saved()

      expect(label()).toBe('Save')
    })

    it.each<[string, Answer]>([
      ['a taken name', failure(409, TAKEN)],
      ['no connection', networkFailure],
      ['a 500', failure(500, INTERNAL)],
    ])('says Save after %s, even when an earlier save worked', async (_name, answer) => {
      await openPage()
      for (const before of ['Save', 'Saved']) {
        expect(label()).toBe(before)
        nextPut = answer
        pressSave()
        await waitFor(() => expect(nextPut).toBeNull()) // the request has arrived
        await waitFor(() => expect(label()).toBe('Save'))
        pressSave()
        await saved()
      }
    })

    it('says Save when the profile was changed elsewhere', async () => {
      await openPage()
      profiles['alice-id'] = { ...ALICE, bio: 'Changed elsewhere' }
      pressSave()

      expect(await alertText()).toBe(CHANGED)
      expect(label()).toBe('Save')
    })
  })
})

// All tabs share one login, so another tab can change the account under this page.
describe('when another account logs in from another tab', () => {
  const showsBob = async () => {
    await waitFor(() => expect(username().value).toBe('bob'))
    expect(values()).toEqual(['bob', 'Bob', '', false])
    expect(document.body.textContent).not.toContain('Alice')
    expect(profiles['bob-id']).toEqual(BOB)
  }

  it("sends no PUT, and shows the new account's own profile", async () => {
    await openPage()
    type(bio(), "Alice's secret")
    cookie = 'bob-id'
    pressSave()

    await showsBob()
    await settle()
    expect(puts).toEqual([])
  })

  it('sends no PUT when neither account has a profile', async () => {
    profiles = {}
    await openPage()
    type(username(), 'alice')
    cookie = 'bob-id'
    pressSave()

    await waitFor(() => expect(username().value).toBe(''))
    await settle()
    expect(puts).toEqual([])
    expect(profiles).toEqual({})
  })

  it('accepts the refusal when it happens between the check and the PUT', async () => {
    await openPage()
    type(bio(), "Alice's secret")
    beforePut = () => (cookie = 'bob-id')
    pressSave()

    await showsBob()
    await settle()
    // One request, which still names Alice, so the server refused it.
    expect(puts.map(({ sentAs, body }) => [sentAs, body.basedOn.userId])).toEqual([['bob-id', 'alice-id']])
  })

  it('checks the session again when it happens before the profile loads', async () => {
    renderPage('/links')
    const link = await within(screen.getByRole('banner')).findByRole('link', { name: 'Profile' })
    const checks = sessionChecks
    cookie = 'bob-id'
    fireEvent.click(link)

    await showsBob()
    expect(sessionChecks).toBeGreaterThan(checks)
    // The page now belongs to Bob, so he can save.
    type(bio(), 'I swim.')
    pressSave()
    await saved()
    expect(puts.map(({ sentAs, body }) => [sentAs, body.basedOn.userId])).toEqual([['bob-id', 'bob-id']])
  })

  it('does not check the session again when the account is the same', async () => {
    renderPage('/links')
    const link = await within(screen.getByRole('banner')).findByRole('link', { name: 'Profile' })
    const checks = sessionChecks
    fireEvent.click(link)
    await screen.findByLabelText('Username')
    pressSave()
    await saved()

    expect(sessionChecks).toBe(checks)
  })

  it('goes to login when the other tab only logged out, without a PUT', async () => {
    await openPage()
    type(bio(), 'New')
    cookie = null
    pressSave()

    expect(await screen.findByRole('heading', { level: 1, name: 'Log in' })).toBeTruthy()
    expect(puts).toEqual([])
  })

  it('goes to login when the session ends between the check and the PUT', async () => {
    await openPage()
    beforePut = () => (cookie = null)
    pressSave()

    expect(await screen.findByRole('heading', { level: 1, name: 'Log in' })).toBeTruthy()
  })
})

describe('when the profile was changed in another tab', () => {
  it('stops before the PUT, takes the new values and keeps the edits', async () => {
    await openPage()
    type(bio(), 'Mine')
    profiles['alice-id'] = { ...ALICE, displayName: 'Changed', isPublic: false }
    pressSave()

    expect(await alertText()).toBe(CHANGED)
    expect(values()).toEqual(['alice', 'Changed', 'Mine', false])
    await settle()
    expect(puts).toEqual([])
    pressSave()
    await saved()
    expect(profiles['alice-id']).toEqual({ username: 'alice', displayName: 'Changed', bio: 'Mine', isPublic: false })
  })

  it.each([
    ['made private', true, false],
    ['made public', false, true],
  ])('does not undo a profile that was %s', async (_name, before, after) => {
    profiles['alice-id'] = { ...ALICE, isPublic: before }
    await openPage()
    type(bio(), 'Mine')
    profiles['alice-id'] = { ...ALICE, isPublic: after }
    pressSave()
    await screen.findByText(CHANGED)
    expect(isPublic().checked).toBe(after)
    pressSave()
    await saved()

    expect(profiles['alice-id']).toEqual({ ...ALICE, bio: 'Mine', isPublic: after })
  })

  it('keeps the edit when both changed the same field', async () => {
    await openPage()
    type(bio(), 'Mine')
    profiles['alice-id'] = { ...ALICE, bio: 'Theirs' }
    pressSave()

    expect(await alertText()).toBe(CHANGED)
    expect(bio().value).toBe('Mine')
    expect(puts).toEqual([])
  })

  it('handles a 412 the same way, and never sends the save again by itself', async () => {
    await openPage()
    type(bio(), 'Mine')
    beforePut = () => (profiles['alice-id'] = { ...ALICE, isPublic: false })
    pressSave()

    expect(await alertText()).toBe(CHANGED)
    expect(values()).toEqual(['alice', 'Alice', 'Mine', false])
    await settle()
    expect(puts).toHaveLength(1)
    expect(profiles['alice-id']).toEqual({ ...ALICE, isPublic: false })
    pressSave()
    await saved()
    expect(profiles['alice-id']).toEqual({ ...ALICE, bio: 'Mine', isPublic: false })
  })

  it('keeps the edits when the profile cannot be loaded after a 412', async () => {
    await openPage()
    type(bio(), 'Mine')
    beforePut = () => {
      profiles['alice-id'] = { ...ALICE, isPublic: false }
      nextGet = networkFailure
    }
    pressSave()

    expect(await alertText()).toBe(NO_RESPONSE)
    expect(bio().value).toBe('Mine')
    // The next save compares again, so the change is still noticed.
    pressSave()
    expect(await screen.findByText(CHANGED)).toBeTruthy()
    expect(isPublic().checked).toBe(false)
    expect(puts).toHaveLength(1)
  })

  it('saves without a warning after an answer got lost', async () => {
    await openPage()
    type(bio(), 'New')
    nextPut = () => {
      profiles['alice-id'] = { ...ALICE, bio: 'New' }
      return networkFailure()
    }
    pressSave()
    expect(await alertText()).toBe(NO_RESPONSE)
    pressSave()

    await saved()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('errors when saving', () => {
  const LENGTH = 'Username must be 3 to 32 characters'

  it.each<[string, Answer, () => HTMLElement, string]>([
    ['a username that is too short', invalid({ path: 'username', message: LENGTH }), username, LENGTH],
    ['a reserved username', invalid({ path: 'username', message: 'This username is reserved' }), username, 'This username is reserved'],
    ['a taken username', failure(409, TAKEN), username, TAKEN],
    [
      'a fifth username',
      failure(409, "You can't add another username. You can still go back to an earlier one."),
      username,
      "You can't add another username. You can still go back to an earlier one.",
    ],
    ['the display name', invalid({ path: 'displayName', message: 'Too long' }), displayName, 'Too long'],
    ['the bio', invalid({ path: 'bio', message: 'No tabs' }), bio, 'No tabs'],
  ])('shows the message for %s beside its field, and moves there', async (_name, answer, field, message) => {
    await openPage()
    type(bio(), 'Mine')
    nextPut = answer
    pressSave()
    await screen.findByText(message)

    expect(document.activeElement).toBe(field())
    expect(field().getAttribute('aria-invalid')).toBe('true')
    const notes = field().getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent)
    expect(notes).toContain(message)
    expect(screen.queryByRole('alert')).toBeNull() // moving focus reads it out already
    expect(bio().value).toBe('Mine')
  })

  it('shows several messages, and moves to the first field', async () => {
    await openPage()
    nextPut = invalid({ path: 'bio', message: 'No tabs' }, { path: 'displayName', message: 'Too long' })
    pressSave()
    await screen.findByText('No tabs')

    expect(screen.getByText('Too long')).toBeTruthy()
    expect(document.activeElement).toBe(displayName())
    pressSave()
    await saved()
    expect(screen.queryByText('Too long')).toBeNull()
    expect(displayName().getAttribute('aria-invalid')).toBe('false')
  })

  it.each<[string, Answer, string]>([
    ['no connection', networkFailure, NO_RESPONSE],
    ['a 400 without a known field', invalid({ path: 'basedOn', message: INTERNAL }), 'Invalid request body'],
    ['a 403', failure(403, 'Request origin not allowed'), 'Request origin not allowed'],
    ['a 500', failure(500, INTERNAL), GENERIC],
    ['an HTML page', () => new Response('<h1>Bad gateway</h1>', { status: 502 }), GENERIC],
  ])('shows a safe message for %s, and keeps the edits', async (_name, answer, message) => {
    await openPage()
    type(bio(), 'Mine')
    nextPut = answer
    act(() => saveButton().focus())
    pressSave()

    expect(await alertText()).toBe(message)
    expect(document.body.textContent).not.toContain('Prisma')
    expect(bio().value).toBe('Mine')
    expect(document.activeElement).toBe(saveButton())
    pressSave()
    await saved()
    expect(profiles['alice-id']!.bio).toBe('Mine')
  })

  it('sends nothing when the profile cannot be checked first', async () => {
    await openPage()
    type(bio(), 'Mine')
    nextGet = networkFailure
    pressSave()

    expect(await alertText()).toBe(NO_RESPONSE)
    expect(puts).toEqual([])
    expect(bio().value).toBe('Mine')
  })

  it.each([
    ['1', `${TOO_MANY}. Try again in about 1 second.`],
    ['37', `${TOO_MANY}. Try again in about 37 seconds.`],
    ['60', `${TOO_MANY}. Try again in about 1 minute.`],
    [null, TOO_MANY],
  ])('uses the Retry-After value %s of a 429', async (seconds, message) => {
    await openPage()
    type(bio(), 'Mine')
    nextPut = failure(429, TOO_MANY, seconds === null ? {} : { 'Retry-After': seconds })
    pressSave()

    expect(await alertText()).toBe(message)
    expect(bio().value).toBe('Mine')
  })
})

describe('the address', () => {
  it("shows and copies the server's address, not one from this page's origin", async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await openPage()

    expect(window.location.origin).not.toBe(APP_ORIGIN)
    expect(main().getByText(`${APP_ORIGIN}/u/alice`)).toBeTruthy()
    fireEvent.click(main().getByRole('button', { name: `Copy ${APP_ORIGIN}/u/alice` }))
    await main().findByText('Copied')
    expect(writeText).toHaveBeenCalledWith(`${APP_ORIGIN}/u/alice`)
  })

  it('names the field to copy from when copying fails', async () => {
    vi.stubGlobal('navigator', {})
    await openPage()
    fireEvent.click(main().getByRole('button', { name: /^Copy/ }))

    const field = await screen.findByLabelText<HTMLInputElement>(`Profile address ${APP_ORIGIN}/u/alice`)
    expect(document.activeElement).toBe(field)
  })

  it('says who can see the saved profile, whatever the checkbox says', async () => {
    const onlyYou = 'Only you can see this profile.'
    await openPage()
    expect(screen.queryByText(onlyYou)).toBeNull()
    fireEvent.click(isPublic())
    expect(screen.queryByText(onlyYou)).toBeNull()
    pressSave()

    expect(await screen.findByText(onlyYou)).toBeTruthy()
  })

  it('warns while the username is being changed, and keeps the saved address', async () => {
    await openPage()
    type(username(), ' ALICE ') // saved as the same name
    expect(screen.queryByText(OLD_ADDRESS)).toBeNull()
    type(username(), 'alicia')
    expect(screen.getByText(OLD_ADDRESS).closest('[role="status"]')).toBeTruthy()
    expect(main().getByText(`${APP_ORIGIN}/u/alice`)).toBeTruthy()
    pressSave()
    await saved()

    expect(screen.queryByText(OLD_ADDRESS)).toBeNull()
  })

  it('does not warn before the first save', async () => {
    profiles['alice-id'] = null
    await openPage()
    type(username(), 'alice')

    expect(screen.queryByText(OLD_ADDRESS)).toBeNull()
  })
})

describe('the preview', () => {
  const blog = { title: 'My blog', shortUrl: 'http://localhost:5050/blog', destination: 'example.com' }

  it('lists the links in the order of the server, before the first save too', async () => {
    profiles['alice-id'] = null
    links = [blog, { title: '<b>Shop</b>', shortUrl: 'http://localhost:5050/shop', destination: null }]
    await openPage()
    const items = within(screen.getByRole('list', { name: 'Links on your profile' })).getAllByRole('listitem')

    expect(items.map((item) => item.textContent)).toEqual(['My blogexample.com', '<b>Shop</b>']) // plain text
    const link = within(items[0]).getByRole<HTMLAnchorElement>('link', { name: 'My blog' })
    expect([link.href, link.target, link.rel]).toEqual([blog.shortUrl, '_blank', 'noopener noreferrer'])
  })

  it('says when there are none', async () => {
    await openPage()

    expect(screen.getByText('No links on your profile yet.')).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('follows the answer to a save', async () => {
    await openPage()
    links = [blog]
    pressSave()

    expect(await screen.findByRole('link', { name: 'My blog' })).toBeTruthy()
  })

  it('offers no way to change the links here', async () => {
    links = [blog]
    await openPage()

    expect(main().getAllByRole('button').map((button) => button.textContent)).toEqual(['Save', 'Copy'])
  })
})

it('links every hint to its field', async () => {
  await openPage()
  const notes = [username(), bio(), isPublic()].map((field) => document.getElementById(field.getAttribute('aria-describedby')!)?.textContent)

  expect(notes).toEqual([
    '3–32 letters, digits or hyphens. You can have up to 4 usernames in total.',
    'Up to 300 characters. Line breaks are kept.',
    'Anyone with the address can then see it.',
  ])
})
