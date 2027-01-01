import { useRef, useState, type ComponentProps, type FormEvent, type KeyboardEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { ApiError, setProfileTitle, type Link } from '../api.ts'
import { Field } from '../Field.tsx'
import { errorStyle, issueFor, userMessage } from '../form-errors.ts'
import { watchNextPress } from '../second-press.ts'

type TitleError = { title?: string; general?: string }

const LINK_GONE = 'This link no longer exists. Reload the page.'

function toTitleError(error: unknown): TitleError {
  if (error instanceof ApiError && error.status === 404) return { general: LINK_GONE }
  const title = issueFor(error, 'profileTitle')
  return title ? { title } : { general: userMessage(error) }
}

// As on My Links: aria-disabled instead of disabled, so a button keeps focus while it works.
const focusStyle = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500'
const saveStyle = `min-w-28 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 aria-disabled:bg-slate-900 aria-disabled:text-slate-400 ${focusStyle}`
const plainStyle = `rounded-md border border-slate-500 px-3 py-1 text-sm font-medium text-slate-900 hover:bg-slate-100 aria-disabled:bg-white aria-disabled:text-slate-500 ${focusStyle}`

type TitleButtonProps = ComponentProps<'button'> & { label: string; shortUrl: string }

// Every row has the same buttons, so each name also says which link it is for.
function TitleButton({ label, shortUrl, ...button }: TitleButtonProps) {
  return (
    <button type="button" className={plainStyle} {...button} aria-label={`${label}: ${shortUrl}`} onMouseDown={watchNextPress}>
      {label}
    </button>
  )
}

function useProfileTitle({ id, profileTitle }: Link, onChanged: (link: Link) => void) {
  const [draft, setDraft] = useState<string | null>(null) // null: not editing
  const [busy, setBusy] = useState<'saving' | 'removing' | null>(null)
  const [error, setError] = useState<TitleError>({})
  const sending = useRef(false) // changes at once, while busy waits for the next render
  const rootRef = useRef<HTMLDivElement>(null)
  const fieldRef = useRef<HTMLInputElement>(null)
  const mainRef = useRef<HTMLButtonElement>(null) // Add to profile or Edit title

  // flushSync updates the page at once, so the new control exists and the user can't move the focus in between.
  const show = (update: () => void, target?: RefObject<HTMLElement | null>) => {
    flushSync(update)
    target?.current?.focus()
  }

  const setEditing = (next: string | null) => {
    if (sending.current) return
    show(() => {
      setDraft(next)
      setError({})
    }, next === null ? mainRef : fieldRef)
  }

  // Sends one request. It isn't cancelled when the user leaves, because the server may have saved it already.
  const send = async (title: string | null) => {
    if (sending.current) return
    sending.current = true
    setBusy(title === null ? 'removing' : 'saving')
    setError({})
    const result = await setProfileTitle(id, title).then(
      (link) => ({ link }),
      (reason: unknown) => ({ error: toTitleError(reason) }),
    )
    sending.current = false
    // The focus moves only if the user hasn't moved it out of this control.
    const here = rootRef.current?.contains(document.activeElement)
    if ('link' in result) {
      const saved = () => {
        setBusy(null)
        setDraft(null)
        onChanged(result.link)
      }
      return show(saved, here ? mainRef : undefined)
    }
    const { title: invalid, general } = result.error
    const failed = () => {
      setBusy(null)
      // Reaching the field reads its error out. Without that, an alert has to say it.
      setError(here ? result.error : { general: invalid ?? general })
    }
    show(failed, here && invalid ? fieldRef : undefined)
  }

  return {
    draft,
    setDraft,
    busy,
    error,
    rootRef,
    fieldRef,
    mainRef,
    edit: () => setEditing(profileTitle ?? ''),
    cancel: () => setEditing(null),
    save: () => void send(draft),
    remove: () => void send(null),
  }
}

// A held Enter key would open, save and open again without end.
const ignoreHeldEnter = (event: KeyboardEvent) => {
  if (event.key === 'Enter' && event.repeat) event.preventDefault()
}

type Props = { link: Link; expired: boolean; onChanged: (link: Link) => void }

// Shows, adds, renames or removes one link's title on the owner's public profile.
export function ProfileTitleControl({ link, expired, onChanged }: Props) {
  const { draft, setDraft, busy, error, rootRef, fieldRef, mainRef, edit, cancel, save, remove } = useProfileTitle(link, onChanged)
  const { id, shortUrl, profileTitle } = link
  const shownId = `profile-title-${id}-shown`
  const published = profileTitle !== null
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save()
  }

  return (
    <div ref={rootRef} onKeyDown={ignoreHeldEnter} className="flex min-w-0 flex-col gap-2">
      {draft === null ? (
        <>
          {published && (
            <div id={shownId} className="text-sm">
              <p className="wrap-anywhere text-slate-900">On your profile: {profileTitle}</p>
              {expired && <p className="text-slate-600">Hidden while expired</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <TitleButton
              ref={mainRef}
              label={published ? 'Edit title' : 'Add to profile'}
              shortUrl={shortUrl}
              aria-describedby={published ? shownId : undefined}
              aria-disabled={busy !== null}
              onClick={edit}
            />
            {published && (
              <TitleButton
                label={busy ? 'Removing…' : 'Remove from profile'}
                shortUrl={shortUrl}
                aria-disabled={busy !== null}
                onClick={remove}
              />
            )}
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-2">
          <Field
            id={`profile-title-${id}`}
            label="Title on your profile"
            aria-label={`Title on your profile: ${shortUrl}`}
            hint="Up to 80 characters"
            error={error.title}
            ref={fieldRef}
            type="text"
            autoComplete="off"
            required
            readOnly={busy !== null}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex flex-wrap gap-3">
            <TitleButton
              type="submit"
              className={saveStyle}
              label={busy ? 'Saving…' : 'Save'}
              shortUrl={shortUrl}
              aria-disabled={busy !== null}
            />
            <TitleButton label="Cancel" shortUrl={shortUrl} aria-disabled={busy !== null} onClick={cancel} />
          </div>
        </form>
      )}
      {error.general && <p role="alert" className={errorStyle}>{error.general}</p>}
    </div>
  )
}
