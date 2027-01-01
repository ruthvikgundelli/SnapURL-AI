import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, createLink, type Link } from '../api.ts'
import { Field } from '../Field.tsx'
import { errorStyle, issueFor, userMessage } from '../form-errors.ts'

type FormError = { url?: string; alias?: string; general?: string }

function toFormError(error: unknown): FormError {
  // A 409 names no field, but a taken alias is its only cause.
  if (error instanceof ApiError && error.status === 409) return { alias: userMessage(error) }
  const fields = { url: issueFor(error, 'url'), alias: issueFor(error, 'alias') }
  return fields.url || fields.alias ? fields : { general: userMessage(error) }
}

const plainText = { type: 'text', autoComplete: 'off', autoCapitalize: 'none', spellCheck: false } as const

export function CreateLinkForm({ onCreated }: { onCreated: (link: Link) => void }) {
  const [url, setUrl] = useState('')
  const [alias, setAlias] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<FormError | null>(null)
  const [createdUrl, setCreatedUrl] = useState<string | null>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const aliasRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (error?.url) urlRef.current?.focus()
    else if (error?.alias) aliasRef.current?.focus()
  }, [error])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (sending) return
    setSending(true)
    setError(null)
    setCreatedUrl(null)
    try {
      // The server rejects an empty alias, so a blank one is left out.
      const link = await createLink({ url, alias: alias.trim() || undefined })
      onCreated(link)
      setCreatedUrl(link.shortUrl)
      setUrl('')
      setAlias('')
      urlRef.current?.focus()
    } catch (failure) {
      setError(toFormError(failure))
    }
    setSending(false)
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {error?.general && <p role="alert" className={errorStyle}>{error.general}</p>}
      {/* Not type="url": the server decides which URLs are valid and explains why. */}
      <Field
        {...plainText}
        id="url"
        label="URL"
        error={error?.url}
        ref={urlRef}
        inputMode="url"
        required
        value={url}
        onChange={(event) => setUrl(event.target.value)}
      />
      <Field
        {...plainText}
        id="alias"
        label="Custom alias (optional)"
        hint="3–32 letters, digits or hyphens"
        error={error?.alias}
        ref={aliasRef}
        value={alias}
        onChange={(event) => setAlias(event.target.value)}
      />
      <button
        type="submit"
        disabled={sending}
        className="self-start rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:opacity-60"
      >
        {sending ? 'Creating…' : 'Create link'}
      </button>
      <p role="status" className="text-sm break-all text-slate-600">
        {createdUrl && `Link created: ${createdUrl}`}
      </p>
    </form>
  )
}
