import { useEffect, useRef, useState, type ComponentProps, type FormEvent } from 'react'
import { Link, Navigate, useLocation } from 'react-router'
import { ApiError, type Credentials, type User } from '../api.ts'
import { useSession } from './session-context.ts'

type FormError = { email?: string; password?: string; general?: string }

type Props = {
  title: string
  submitLabel: string
  sendingLabel: string
  send: (input: Credentials) => Promise<{ user: User }>
  passwordAutoComplete: 'current-password' | 'new-password'
  passwordMinLength?: number
  passwordHint?: string
  other: { question: string; label: string; to: string }
}

// The API writes these messages for users. Any other failure gets a fixed text,
// so an unexpected response can't put internal details on the page.
const USER_FACING = [0, 400, 401, 403, 409, 429, 503] // 0: no response, message from api.ts

function waitText(seconds: number): string {
  const [amount, unit] = seconds < 60 ? [seconds, 'second'] : [Math.ceil(seconds / 60), 'minute']
  return `Try again in about ${amount} ${unit}${amount === 1 ? '' : 's'}.`
}

function toFormError(error: unknown): FormError {
  if (!(error instanceof ApiError) || !USER_FACING.includes(error.status)) {
    return { general: 'Something went wrong. Please try again.' }
  }
  const issueFor = (field: string) => error.issues.find((issue) => issue.path === field)?.message
  const fields = { email: issueFor('email'), password: issueFor('password') }
  if (fields.email || fields.password) return fields
  if (error.status === 429 && error.retryAfterSeconds !== null) {
    return { general: `${error.message}. ${waitText(error.retryAfterSeconds)}` }
  }
  return { general: error.message }
}

const errorStyle = 'text-sm text-red-700'

type FieldProps = ComponentProps<'input'> & { id: string; label: string; hint?: string; error?: string }

function Field({ id, label, hint, error, ...input }: FieldProps) {
  const notes = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-slate-900">{label}</label>
      <input
        {...input}
        id={id}
        required
        aria-invalid={error !== undefined}
        aria-describedby={notes || undefined}
        className="w-full rounded-md border border-slate-400 bg-white px-3 py-2 text-slate-900 aria-invalid:border-red-700"
      />
      {hint && <p id={`${id}-hint`} className="text-sm text-slate-600">{hint}</p>}
      {error && <p id={`${id}-error`} className={errorStyle}>{error}</p>}
    </div>
  )
}

// The login and register pages differ only in their props.
export function AuthForm(props: Props) {
  const { session, setSession } = useSession()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<FormError | null>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (error) (error.email ? emailRef : passwordRef).current?.focus()
  }, [error])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (sending) return
    setSending(true)
    setError(null)
    try {
      const { user } = await props.send({ email, password })
      setSession({ status: 'logged-in', user })
    } catch (failure) {
      setError(toFormError(failure))
      setPassword('')
    }
    setSending(false)
  }

  // No form until the first check answers: its late 401 would undo a login made meanwhile.
  if (session.status === 'loading') {
    return <p role="status" className="p-6 text-center text-slate-600">Checking your session…</p>
  }
  // Covers both a login that just succeeded and a visitor who was already logged in.
  // `from` comes from router state, never the URL, so a crafted link can't choose it.
  if (session.status === 'logged-in') return <Navigate to={location.state?.from ?? '/'} replace />

  return (
    <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-10">
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">{props.title}</h1>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {error?.general && <p role="alert" className={errorStyle}>{error.general}</p>}
        <Field
          id="email"
          label="Email"
          error={error?.email}
          ref={emailRef}
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        {/* No maxLength: it would silently cut off a long pasted password. */}
        <Field
          id="password"
          label="Password"
          hint={props.passwordHint}
          error={error?.password}
          ref={passwordRef}
          type="password"
          autoComplete={props.passwordAutoComplete}
          minLength={props.passwordMinLength}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button
          type="submit"
          disabled={sending}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-60"
        >
          {sending ? props.sendingLabel : props.submitLabel}
        </button>
      </form>
      <p className="text-sm text-slate-600">
        {props.other.question}{' '}
        <Link to={props.other.to} state={location.state} className="text-slate-700 underline hover:text-slate-900">
          {props.other.label}
        </Link>
      </p>
    </div>
  )
}
