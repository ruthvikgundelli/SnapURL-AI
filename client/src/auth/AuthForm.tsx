import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation } from 'react-router'
import type { Credentials, User } from '../api.ts'
import { Field } from '../Field.tsx'
import { errorStyle, issueFor, userMessage } from '../form-errors.ts'
import { useSession } from './session-context.ts'
import { PageHeading } from '../PageHeading.tsx'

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

function toFormError(error: unknown): FormError {
  const fields = { email: issueFor(error, 'email'), password: issueFor(error, 'password') }
  return fields.email || fields.password ? fields : { general: userMessage(error) }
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

  // One string, because React allows a title only one child.
  const pageTitle = <title>{`${props.title} | SnapURL-AI`}</title>

  // No form until the first check answers: its late 401 would undo a login made meanwhile.
  if (session.status === 'loading') {
    return <>{pageTitle}<p role="status" className="p-6 text-center text-slate-600">Checking your session…</p></>
  }
  // Covers both a login that just succeeded and a visitor who was already logged in.
  // `from` comes from router state, never the URL, so a crafted link can't choose it.
  if (session.status === 'logged-in') return <Navigate to={location.state?.from ?? '/dashboard'} replace />

  return (
    <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-10">
      {pageTitle}
      <PageHeading>{props.title}</PageHeading>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {error?.general && <p role="alert" className={errorStyle}>{error.general}</p>}
        <Field
          id="email"
          label="Email"
          error={error?.email}
          ref={emailRef}
          type="email"
          required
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
          required
          autoComplete={props.passwordAutoComplete}
          minLength={props.passwordMinLength}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button
          type="submit"
          disabled={sending}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:opacity-60"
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
