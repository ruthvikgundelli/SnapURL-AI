import type { ComponentProps } from 'react'
import { errorStyle } from './form-errors.ts'

type Props = ComponentProps<'input'> & { id: string; label: string; hint?: string; error?: string }

export function Field({ id, label, hint, error, ...input }: Props) {
  const notes = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-slate-900">{label}</label>
      <input
        {...input}
        id={id}
        aria-invalid={error !== undefined}
        aria-describedby={notes || undefined}
        className="w-full rounded-md border border-slate-500 bg-white px-3 py-2 text-slate-900 aria-invalid:border-red-700"
      />
      {hint && <p id={`${id}-hint`} className="text-sm text-slate-600">{hint}</p>}
      {error && <p id={`${id}-error`} className={errorStyle}>{error}</p>}
    </div>
  )
}

type TextAreaProps = ComponentProps<'textarea'> & { id: string; label: string; hint?: string; error?: string }

// Field for text with several lines.
export function TextAreaField({ id, label, hint, error, ...textarea }: TextAreaProps) {
  const notes = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-slate-900">{label}</label>
      <textarea
        {...textarea}
        id={id}
        aria-invalid={error !== undefined}
        aria-describedby={notes || undefined}
        className="w-full rounded-md border border-slate-500 bg-white px-3 py-2 text-slate-900 aria-invalid:border-red-700"
      />
      {hint && <p id={`${id}-hint`} className="text-sm text-slate-600">{hint}</p>}
      {error && <p id={`${id}-error`} className={errorStyle}>{error}</p>}
    </div>
  )
}
