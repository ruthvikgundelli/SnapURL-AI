import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, type OwnProfile } from '../api.ts'
import { Field, TextAreaField } from '../Field.tsx'
import { errorStyle, issueFor, userMessage } from '../form-errors.ts'
import { CopyButton } from '../links/CopyButton.tsx'
import { PageHeading } from '../PageHeading.tsx'
import { ProfileLinks } from '../profile/ProfileLinks.tsx'
import { useProfile, type ProfileForm } from '../profile/useProfile.ts'

type FormError = { username?: string; displayName?: string; bio?: string; general?: string }

// As on My Links: aria-disabled instead of disabled, so a button keeps focus while it works.
const buttonStyle =
  'min-w-28 self-start rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 aria-disabled:bg-slate-900 aria-disabled:text-slate-400'

function toFormError(error: unknown): FormError {
  // A 409 names no field, but it is always about the username.
  if (error instanceof ApiError && error.status === 409) return { username: userMessage(error) }
  const fields = {
    username: issueFor(error, 'username'),
    displayName: issueFor(error, 'displayName'),
    bio: issueFor(error, 'bio'),
  }
  return fields.username || fields.displayName || fields.bio ? fields : { general: userMessage(error) }
}

// Messages that appear or disappear move Save, so the second click of a double click can land beside it.
// It must not take the focus or use another control, such as the public checkbox. Each listener handles
// one event. A detail above 1 means that the event continues the click that began on Save.
const once = { capture: true, once: true }
const ignoreClick = (click: MouseEvent) => {
  if (click.detail < 2) return
  click.preventDefault()
  click.stopPropagation()
}
const ignoreSecondPress = (press: MouseEvent) => {
  if (press.detail < 2) return
  press.preventDefault()
  document.addEventListener('click', ignoreClick, once)
  watchNextPress() // for a third click
}
const watchNextPress = () => document.addEventListener('mousedown', ignoreSecondPress, once)

// A save puts the stored values into the form, so any difference is an edit made since.
const isStored = (form: ProfileForm, stored: OwnProfile['profile'] | undefined) =>
  form.username === stored?.username &&
  form.displayName === (stored.displayName ?? '') &&
  form.bio === (stored.bio ?? '') &&
  form.isPublic === stored.isPublic

function EditForm({ profile }: { profile: ReturnType<typeof useProfile> }) {
  const { own, form, change, saving, outcome, save, retried } = profile
  const formRef = useRef<HTMLFormElement>(null)
  const error: FormError = outcome?.name === 'failed' ? toFormError(outcome.error) : {}
  const savedName = own?.profile?.username
  // VoiceOver stays silent when "Profile saved." comes back, but it announces a new label on the focused button.
  const saveLabel = outcome?.name === 'saved' && isStored(form, own?.profile) ? 'Saved' : 'Save'
  const renaming = savedName !== undefined && form.username.trim().toLowerCase() !== savedName

  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [outcome])

  // Retry has just disappeared. If it had the focus, the body has it now.
  useEffect(() => {
    if (retried && document.activeElement === document.body) formRef.current?.querySelector('input')?.focus()
  }, [retried])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void save()
  }

  return (
    <form ref={formRef} onSubmit={submit} className="flex flex-col gap-4">
      <div>
        <Field
          id="username"
          label="Username"
          hint="3–32 letters, digits or hyphens. You can have up to 4 usernames in total."
          error={error.username}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={form.username}
          onChange={(event) => change({ username: event.target.value })}
        />
        <p role="status" className="text-sm text-slate-900">
          {renaming && 'Your old address will stop working. It stays reserved for you.'}
        </p>
      </div>
      <Field
        id="display-name"
        label="Display name (optional)"
        error={error.displayName}
        type="text"
        autoComplete="off"
        value={form.displayName}
        onChange={(event) => change({ displayName: event.target.value })}
      />
      <TextAreaField
        id="bio"
        label="Bio (optional)"
        hint="Up to 300 characters. Line breaks are kept."
        error={error.bio}
        rows={4}
        value={form.bio}
        onChange={(event) => change({ bio: event.target.value })}
      />
      <div className="flex flex-col gap-1">
        <label className="flex items-center gap-2 self-start text-sm font-medium text-slate-900">
          <input
            type="checkbox"
            aria-describedby="public-hint"
            className="size-4"
            checked={form.isPublic}
            onChange={(event) => change({ isPublic: event.target.checked })}
          />
          Make my profile public
        </label>
        <p id="public-hint" className="text-sm text-slate-600">Anyone with the address can then see it.</p>
      </div>
      {/* A fast save can finish between the two clicks of a double click. The second one must not save again. */}
      <button
        type="submit"
        aria-disabled={saving}
        onMouseDown={watchNextPress}
        onClick={(event) => event.detail > 1 && event.preventDefault()}
        className={buttonStyle}
      >
        {saving ? 'Saving…' : saveLabel}
      </button>
      <p role="status" className="text-sm text-slate-600">{outcome?.name === 'saved' && 'Profile saved.'}</p>
      {/* Beside Save, because the top of the form can be out of sight on a phone. */}
      {error.general && <p role="alert" className={errorStyle}>{error.general}</p>}
      {outcome?.name === 'changed-elsewhere' && (
        <p role="alert" className={errorStyle}>
          Your profile was changed in another tab or device. Check the fields and save again.
        </p>
      )}
    </form>
  )
}

// The profile as it is saved, whatever the form says.
function SavedProfile({ own: { profile, profileUrl, links } }: { own: OwnProfile }) {
  return (
    <>
      {profile && profileUrl && (
        <section aria-labelledby="address" className="flex flex-col gap-2">
          <h2 id="address" className="text-lg font-semibold text-slate-900">Your address</h2>
          <p className="break-all text-slate-900">{profileUrl}</p>
          {!profile.isPublic && <p className="text-sm text-slate-600">Only you can see this profile.</p>}
          <CopyButton key={profileUrl} shortUrl={profileUrl} label="Profile address" />
        </section>
      )}
      <section className="flex flex-col gap-3">
        <h2 id="profile-links" className="text-lg font-semibold text-slate-900">Links on your profile</h2>
        {links.length > 0 ? (
          <ProfileLinks links={links} labelledBy="profile-links" />
        ) : (
          <p className="text-slate-600">No links on your profile yet.</p>
        )}
        <p className="text-sm text-slate-600">Expired links are hidden from visitors.</p>
      </section>
    </>
  )
}

// VoiceOver announces text that is added to a status region, but not a region that appears with its text.
function LoadingStatus() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 250)
    return () => clearTimeout(timer)
  }, [])
  return <p role="status" className="text-slate-600">{shown && 'Loading your profile…'}</p>
}

export function ProfilePage() {
  const profile = useProfile()
  const { load, retried, retry, own } = profile
  const loading = load.name === 'loading'
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <title>Profile | SnapURL-AI</title>
      <PageHeading>Profile</PageHeading>
      {loading && !retried && <LoadingStatus />}
      {load.name === 'error' && <p role="alert" className={errorStyle}>{userMessage(load.error)}</p>}
      {(load.name === 'error' || (loading && retried)) && (
        <button type="button" onClick={retry} aria-disabled={loading} className={buttonStyle}>
          {loading ? 'Loading…' : 'Retry'}
        </button>
      )}
      {own && (
        <>
          <EditForm profile={profile} />
          <SavedProfile own={own} />
        </>
      )}
    </div>
  )
}
