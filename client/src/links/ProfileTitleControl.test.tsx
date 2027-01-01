import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setUnauthorizedHandler, type Link } from '../api.ts'
import { ProfileTitleControl } from './ProfileTitleControl.tsx'

const SHORT_URL = 'http://localhost:5050/a'
const GENERIC = 'Something went wrong. Please try again.'
const FULL = 'Your profile already shows 50 links. Remove one before adding another.'
const TOO_LONG = 'Title must be at most 80 characters'
const INTERNAL = 'PrismaClientKnownRequestError at /app/server/src/links/link-service.ts:42'

const link: Link = {
  id: 'id-a',
  code: 'a',
  shortUrl: SHORT_URL,
  originalUrl: 'https://example.com/a',
  expiresAt: null,
  profileTitle: null,
  createdAt: '2026-12-20T12:00:00.000Z',
}
const published = { ...link, profileTitle: 'My blog' }

type Answer = () => Response | Promise<Response>
const ok = (profileTitle: string | null, changes: Partial<Link> = {}): Answer => () =>
  Response.json({ ...link, ...changes, profileTitle })
const failure = (status: number, body: object, retryAfter?: string): Answer => () =>
  Response.json(body, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
const networkFailure = () => Promise.reject(new TypeError('Failed to fetch'))
const invalid = failure(400, { error: 'Invalid request body', issues: [{ path: 'profileTitle', message: TOO_LONG }] })
const profileFull = failure(409, { error: FULL })

// An answer the test sends when it chooses to.
function deferred() {
  let send!: (response: Response | Promise<Response>) => void
  const response = new Promise<Response>((resolve) => (send = resolve))
  return { answer: () => response, send: (answer: Answer) => act(async () => send(answer())) }
}

afterEach(() => setUnauthorizedHandler(null))

// Keeps the link like My Links does. Tests may change api.answer.
function renderControl(start: Link, answer: Answer = ok(null), expired = false) {
  const api = { answer }
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => api.answer())
  vi.stubGlobal('fetch', fetchMock)
  const onChanged = vi.fn()
  function Row() {
    const [current, setCurrent] = useState(start)
    const change = (next: Link) => {
      onChanged(next)
      setCurrent(next)
    }
    return <ProfileTitleControl link={current} expired={expired} onChanged={change} />
  }
  const { unmount } = render(
    <StrictMode>
      <Row />
      <button type="button">Elsewhere</button>
    </StrictMode>,
  )
  const bodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
  return { api, bodies, fetchMock, onChanged, unmount }
}

const button = (label: string) => screen.getByRole<HTMLButtonElement>('button', { name: `${label}: ${SHORT_URL}` })
const findButton = (label: string) => screen.findByRole('button', { name: `${label}: ${SHORT_URL}` })
const queryButton = (label: string) => screen.queryByRole('button', { name: `${label}: ${SHORT_URL}` })
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: `Title on your profile: ${SHORT_URL}` })
const type = (value: string) => fireEvent.change(field(), { target: { value } })
const elsewhere = () => screen.getByRole('button', { name: 'Elsewhere' })
const focused = () => document.activeElement
// Like a real click: the button takes the focus.
const press = (label: string) => {
  button(label).focus()
  fireEvent.click(button(label))
}
const edit = (start: Link, title: string) => {
  press(start.profileTitle === null ? 'Add to profile' : 'Edit title')
  type(title)
}

describe('what it shows', () => {
  it('offers to add a link that is not on the profile', () => {
    renderControl(link)

    expect(button('Add to profile').textContent).toBe('Add to profile')
    expect(screen.getAllByRole('button')).toHaveLength(2) // with Elsewhere
    expect(screen.queryByText(/On your profile/)).toBeNull()
  })

  it('shows the title of a link on the profile, as plain text that can wrap', () => {
    const title = '<b>My</b> blog'
    renderControl({ ...link, profileTitle: title })

    const shown = screen.getByText(`On your profile: ${title}`)
    expect(shown.className).toContain('wrap-anywhere')
    expect(queryButton('Add to profile')).toBeNull()
    expect(button('Remove from profile').textContent).toBe('Remove from profile')
  })

  it('describes Edit title with the title, so a screen reader reads it when a save ends there', () => {
    renderControl(published, undefined, true)

    const description = document.getElementById(button('Edit title').getAttribute('aria-describedby')!)
    expect(description?.textContent).toBe('On your profile: My blogHidden while expired')
  })

  it.each([
    ['expired and on the profile', published, true, true],
    ['expired but not on the profile', link, true, false],
    ['on the profile and not expired', published, false, false],
  ])('the note for a link that is %s', (_name, start, expired, noted) => {
    renderControl(start, undefined, expired)

    expect(screen.queryByText('Hidden while expired') !== null).toBe(noted)
  })
})

describe('add and rename', () => {
  it.each([
    ['adds', link, ''],
    ['renames', published, 'My blog'],
  ])('%s with one request, and shows the title the server returned', async (_name, start, before) => {
    const { bodies, fetchMock, onChanged } = renderControl(start, ok('New title', { originalUrl: 'https://new.example/' }))

    press(start.profileTitle === null ? 'Add to profile' : 'Edit title')
    expect(field().value).toBe(before)
    type('  New title ')
    press('Save')
    expect(await screen.findByText('On your profile: New title')).toBeTruthy()

    expect(bodies()).toEqual([{ profileTitle: '  New title ' }]) // the server trims
    expect(fetchMock.mock.calls[0]).toMatchObject(['/api/links/id-a', { method: 'PATCH' }])
    expect(onChanged.mock.calls).toEqual([
      [{ ...link, originalUrl: 'https://new.example/', profileTitle: 'New title' }],
    ])
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('sends nothing for an empty title, and leaves every other rule to the server', () => {
    const { fetchMock } = renderControl(link)
    press('Add to profile')
    press('Save')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(field().required).toBe(true)
    expect(field().maxLength).toBe(-1)
  })

  it('locks the title and ignores Save and Cancel while saving', async () => {
    const answer = deferred()
    const { fetchMock } = renderControl(published, answer.answer)
    edit(published, 'New')
    press('Save')

    const saving = button('Saving…')
    expect(focused()).toBe(saving)
    expect(saving.getAttribute('aria-disabled')).toBe('true')
    expect(button('Cancel').getAttribute('aria-disabled')).toBe('true')
    expect(field().readOnly).toBe(true)
    fireEvent.click(saving)
    fireEvent.submit(field().form!)
    fireEvent.click(button('Cancel'))
    expect(field().value).toBe('New')

    await answer.send(ok('New'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByText('On your profile: New')).toBeTruthy()
  })
})

describe('cancel', () => {
  it.each([
    ['Add to profile', link],
    ['Edit title', published],
  ])('drops the draft without a request, and returns the focus to "%s"', (label, start) => {
    const { fetchMock } = renderControl(start)
    edit(start, 'Unfinished')
    press('Cancel')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(focused()).toBe(button(label))
    press(label)
    expect(field().value).toBe(start.profileTitle ?? '')
  })

  it('removes the error too', async () => {
    renderControl(link, profileFull)
    edit(link, 'New')
    press('Save')
    await screen.findByRole('alert')
    press('Cancel')

    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('remove', () => {
  it('takes the link off the profile with one request, and keeps the link', async () => {
    const answer = deferred()
    const { bodies, fetchMock, onChanged } = renderControl(published, answer.answer)
    press('Remove from profile')

    const removing = button('Removing…')
    expect(focused()).toBe(removing)
    expect(removing.getAttribute('aria-disabled')).toBe('true')
    expect(button('Edit title').getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(removing)
    fireEvent.click(button('Edit title'))
    expect(screen.queryByRole('textbox')).toBeNull()

    await answer.send(ok(null))
    expect(focused()).toBe(button('Add to profile'))
    expect(screen.queryByText(/On your profile/)).toBeNull()
    expect(bodies()).toEqual([{ profileTitle: null }])
    expect(fetchMock.mock.calls[0]).toMatchObject(['/api/links/id-a', { method: 'PATCH' }])
    expect(onChanged.mock.calls).toEqual([[link]])
  })

  it('keeps the title and the focus when it fails, and works the second time', async () => {
    const { api, fetchMock } = renderControl(published, networkFailure)
    press('Remove from profile')

    expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the server. Please try again.')
    expect(screen.getByText('On your profile: My blog')).toBeTruthy()
    expect(focused()).toBe(button('Remove from profile'))
    expect(fetchMock).toHaveBeenCalledTimes(1) // no automatic retry

    api.answer = ok(null)
    press('Remove from profile')
    await findButton('Add to profile')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('errors while saving', () => {
  it.each([
    ['the 50-link limit', profileFull, FULL],
    ['a deleted link', failure(404, { error: 'Link not found' }), 'This link no longer exists. Reload the page.'],
    ['too many changes', failure(429, { error: 'Too many requests' }, '37'), 'Too many requests. Try again in about 37 seconds.'],
    ['a 400 about something else', failure(400, { error: 'Invalid request body' }), 'Invalid request body'],
    ['a 403', failure(403, { error: 'Forbidden' }), 'Forbidden'],
    ['a 500, without its details', failure(500, { error: INTERNAL }), GENERIC],
    ['no connection', networkFailure, 'Could not reach the server. Please try again.'],
  ])('announces %s once and keeps the draft', async (_name, answer, message) => {
    const { api, fetchMock, onChanged } = renderControl(published, answer)
    edit(published, 'New')
    press('Save')

    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.getAllByText(message)).toHaveLength(1)
    expect(field().value).toBe('New')
    expect(field().readOnly).toBe(false)
    expect(focused()).toBe(button('Save'))
    expect(onChanged).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1) // no automatic retry

    api.answer = ok('New')
    press('Save')
    expect(await screen.findByText('On your profile: New')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('removes the old error while the next save is running, so the same one is announced again', async () => {
    const { api } = renderControl(link, profileFull)
    edit(link, 'New')
    press('Save')
    await screen.findByRole('alert')

    const next = deferred()
    api.answer = next.answer
    press('Save')
    expect(screen.queryByRole('alert')).toBeNull()
    await next.send(profileFull)
    expect(screen.getByRole('alert').textContent).toBe(FULL)
  })

  it('shows an invalid title at the field and moves the focus there', async () => {
    renderControl(link, invalid)
    edit(link, 'x'.repeat(81))
    press('Save')

    await waitFor(() => expect(focused()).toBe(field()))
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(field().value).toBe('x'.repeat(81))
    const notes = field().getAttribute('aria-describedby')!.split(' ')
    expect(notes.map((id) => document.getElementById(id)!.textContent)).toContain(TOO_LONG)
    expect(screen.queryByRole('alert')).toBeNull() // the focus reads it out
  })

  it('announces an invalid title instead when the user has moved on', async () => {
    const answer = deferred()
    renderControl(link, answer.answer)
    edit(link, 'x'.repeat(81))
    press('Save')
    elsewhere().focus()
    await answer.send(invalid)

    expect(focused()).toBe(elsewhere())
    expect(screen.getByRole('alert').textContent).toBe(TOO_LONG)
    expect(screen.getAllByText(TOO_LONG)).toHaveLength(1)
  })

  it('reports an ended session, so the app can go to login', async () => {
    const onUnauthorized = vi.fn()
    setUnauthorizedHandler(onUnauthorized)
    renderControl(link, failure(401, { error: 'Authentication required' }))
    edit(link, 'New')
    press('Save')

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1))
  })
})

describe('focus', () => {
  it.each([
    ['Add to profile', link],
    ['Edit title', published],
  ])('moves to the field when "%s" opens it', (label, start) => {
    renderControl(start)
    press(label)

    expect(focused()).toBe(field())
  })

  it.each(['Save', 'the field'])('moves to Edit title after a save from %s', async (from) => {
    renderControl(link, ok('New'))
    edit(link, 'New')
    if (from === 'Save') press('Save')
    else fireEvent.submit(field().form!) // Enter, with the focus in the field
    await findButton('Edit title')

    expect(focused()).toBe(button('Edit title'))
  })

  it.each([
    ['save', () => press('Save'), ok('New')],
    ['failed save', () => press('Save'), profileFull],
    ['removal', () => press('Remove from profile'), ok(null)],
    ['failed removal', () => press('Remove from profile'), networkFailure],
  ])('stays where the user moved it during a %s', async (name, start, result) => {
    const answer = deferred()
    renderControl(published, answer.answer)
    if (name.includes('save')) edit(published, 'New')
    start()
    elsewhere().focus()
    await answer.send(result)

    expect(queryButton('Saving…') ?? queryButton('Removing…')).toBeNull()
    expect(focused()).toBe(elsewhere())
  })

  it('is not taken back when the user clicked an empty part of the page', async () => {
    const answer = deferred()
    renderControl(published, answer.answer)
    press('Remove from profile')
    ;(focused() as HTMLElement).blur()
    await answer.send(ok(null))

    expect(button('Add to profile')).toBeTruthy()
    expect(focused()).toBe(document.body)
  })

  it('is not lost when the user moved to Cancel during a save', async () => {
    const answer = deferred()
    renderControl(link, answer.answer)
    edit(link, 'New')
    press('Save')
    button('Cancel').focus()
    await answer.send(ok('New'))

    expect(focused()).toBe(button('Edit title'))
  })
})

describe('one request for each action', () => {
  it.each([
    ['Save', { profileTitle: 'New' }],
    ['Remove from profile', { profileTitle: null }],
  ])('sends one for rapid clicks on %s, even before the page redraws', async (label, body) => {
    const { bodies } = renderControl(published, () => new Promise<Response>(() => {}))
    if (label === 'Save') edit(published, 'New')
    await act(async () => {
      fireEvent.click(button(label))
      fireEvent.click(button(label))
    })

    expect(bodies()).toEqual([body])
  })

  // Holding Enter repeats the key. After a save the focus is on Edit title, so it would open and save again and again.
  it('ignores a held Enter key, but not a pressed one', () => {
    renderControl(published)
    press('Edit title')

    expect(fireEvent.keyDown(field(), { key: 'Enter', repeat: true })).toBe(false)
    expect(fireEvent.keyDown(button('Save'), { key: 'Enter', repeat: true })).toBe(false)
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(field(), { key: 'a', repeat: true })).toBe(true)
  })

  // The row changes its height, so the second click can land on another link's button.
  it.each(['Add to profile', 'Edit title', 'Remove from profile', 'Save', 'Cancel'])(
    'the second click of a double click on %s uses nothing else',
    async (label) => {
      const start = label === 'Add to profile' ? link : published
      renderControl(start, ok(label === 'Save' ? 'New' : null))
      if (label === 'Save' || label === 'Cancel') edit(start, 'New')
      const clicked = vi.fn()
      elsewhere().addEventListener('click', clicked)

      fireEvent.mouseDown(button(label), { detail: 1 })
      button(label).focus()
      await act(async () => void fireEvent.click(button(label), { detail: 1 }))
      const after = focused()
      expect(fireEvent.mouseDown(elsewhere(), { detail: 2 })).toBe(false) // so the focus stays
      fireEvent.click(elsewhere(), { detail: 2 })

      expect(clicked).not.toHaveBeenCalled()
      expect(focused()).toBe(after)
      fireEvent.mouseDown(elsewhere(), { detail: 1 })
      fireEvent.click(elsewhere(), { detail: 1 })
      expect(clicked).toHaveBeenCalledTimes(1)
    },
  )
})

it('finishes quietly when the user has left the page', async () => {
  const errors = vi.spyOn(console, 'error')
  const answer = deferred()
  const { fetchMock, unmount } = renderControl(link, answer.answer)
  edit(link, 'New')
  press('Save')
  unmount()
  await answer.send(ok('New'))

  // Not aborted: the server may have saved it already.
  expect(fetchMock.mock.calls[0]![1]?.signal).toBeUndefined()
  expect(errors).not.toHaveBeenCalled()
})
