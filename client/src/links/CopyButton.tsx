import { useEffect, useRef, useState } from 'react'
import { errorStyle } from '../form-errors.ts'

const COPIED_MS = 3000

// `label` names the field to copy from by hand, when copying fails.
export function CopyButton({ shortUrl, label = 'Short URL' }: { shortUrl: string; label?: string }) {
  // A new object for every attempt, so a second copy restarts the timer.
  const [result, setResult] = useState<{ copied: boolean } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!result) return
    if (!result.copied) {
      inputRef.current?.focus()
      inputRef.current?.select()
      return
    }
    const timer = setTimeout(() => setResult(null), COPIED_MS)
    return () => clearTimeout(timer)
  }, [result])

  const copy = async () => {
    try {
      // Browsers leave out navigator.clipboard on plain http pages, so this can throw too.
      await navigator.clipboard.writeText(shortUrl)
      setResult({ copied: true })
    } catch {
      setResult({ copied: false })
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${shortUrl}`}
          className="rounded-md border border-slate-500 px-3 py-1 text-sm font-medium text-slate-900 hover:bg-slate-100"
        >
          Copy
        </button>
        <span role="status" className="text-sm text-slate-600">{result?.copied && 'Copied'}</span>
      </div>
      {result?.copied === false && (
        <>
          <p role="alert" className={errorStyle}>Could not copy. Copy the selected URL instead.</p>
          <input
            ref={inputRef}
            readOnly
            value={shortUrl}
            aria-label={`${label} ${shortUrl}`}
            className="w-full rounded-md border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </>
      )}
    </div>
  )
}
