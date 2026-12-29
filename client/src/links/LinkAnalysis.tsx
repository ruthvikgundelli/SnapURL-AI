import { ApiError, type AnalysisView } from '../api.ts'
import { duration, errorStyle, userMessage } from '../form-errors.ts'
import { useLinkAnalysis } from './useLinkAnalysis.ts'

type Analysis = NonNullable<AnalysisView['analysis']>

const buttonStyle =
  'shrink-0 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 aria-disabled:bg-slate-900 aria-disabled:text-slate-400'

const FAILURES = new Map([
  ['page_unreachable', "We couldn't reach the page."],
  ['page_refused', "The page didn't allow us to read it."],
  ['page_unsupported', "We couldn't find enough readable text on the page."],
  ['content_blocked', 'The AI service declined to analyse this page.'],
  ['ai_unavailable', 'The AI service had a problem.'],
  ['daily_limit', "Today's analyses for the whole app are used up. Try again after midnight UTC."],
])

// The server's text for the daily limit. Both limits answer 429, and near midnight UTC this one has
// a short wait too, so only the text tells them apart.
const DAILY_LIMIT = "You have used all of today's page analyses"

function requestMessage(error: unknown): string {
  const daily = error instanceof ApiError && error.status === 429 && error.message === DAILY_LIMIT
  if (!daily || error.retryAfterSeconds === null) return userMessage(error)
  return `${error.message}. The limit resets in about ${duration(error.retryAfterSeconds)}.`
}

// A reason for an earlier destination could be mistaken for one about the new page.
function failureText({ errorCode, isCurrent }: Analysis['job']): string {
  if (!isCurrent) return "The earlier destination couldn't be analysed."
  return FAILURES.get(errorCode ?? '') ?? "The analysis didn't finish."
}

function actionLabel(analysis: AnalysisView['analysis']): string {
  if (!analysis) return 'Analyse page'
  if (!analysis.job.isCurrent) return 'Analyse new destination'
  if (analysis.job.status === 'failed') return 'Try again'
  return analysis.result ? 'Analyse again' : 'Analyse page'
}

// The AI's words are untrusted, so they are only ever shown as plain text.
function Result({ result }: { result: NonNullable<Analysis['result']> }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-slate-200 bg-white p-4 text-sm text-slate-700">
      {!result.isCurrent && (
        <p className="font-medium wrap-anywhere text-slate-900">
          This describes an earlier destination: <span className="font-normal">{result.url}</span>
        </p>
      )}
      <p className="text-base wrap-anywhere text-slate-900">{result.summary}</p>
      <dl className="flex flex-col gap-1">
        <div className="flex gap-2">
          <dt>Category</dt>
          <dd className="min-w-0 wrap-anywhere text-slate-900 capitalize">{result.category}</dd>
        </div>
        {result.topics.length > 0 && (
          <div className="flex gap-2">
            <dt>Topics</dt>
            <dd className="min-w-0 wrap-anywhere text-slate-900">{result.topics.join(', ')}</dd>
          </div>
        )}
      </dl>
      <p>
        Analysed{' '}
        <time dateTime={result.analysedAt}>
          {new Date(result.analysedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
        </time>
      </p>
      <p>AI-generated, may be wrong</p>
    </div>
  )
}

type Props = { linkId: string; onNotFound: () => void }

export function LinkAnalysis({ linkId, onNotFound }: Props) {
  const { view, phase, error, waited, start, readAgain } = useLinkAnalysis(linkId, onNotFound)
  const busy = phase === 'busy'
  const analysis = view?.analysis ?? null
  const job = analysis?.job
  const active = job?.status === 'queued' || job?.status === 'running'
  const settled = view?.enabled === true && phase === 'ready' && error === null
  const failed = settled && job?.status === 'failed'

  let label = actionLabel(analysis)
  if (phase === 'paused') label = 'Check again'
  if (busy) label = view ? 'Analysing…' : 'Loading…'

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="text-xl font-bold text-slate-900">Page analysis</h2>
      {view?.enabled && <p className="text-sm text-slate-600">The page's text is sent to Google Gemini.</p>}
      {/* One button for everything, and aria-disabled instead of disabled, so it keeps focus.
          It stays above everything that changes, so it never moves. */}
      {(view ? view.enabled : phase !== 'loading') && (
        <div className="flex flex-wrap items-start gap-3">
          <button
            type="button"
            onClick={phase === 'paused' ? readAgain : start}
            aria-disabled={busy}
            className={buttonStyle}
          >
            {label}
          </button>
          {error !== null && <p role="alert" className={errorStyle}>{requestMessage(error)}</p>}
        </div>
      )}
      {view?.enabled && active && !job.isCurrent && (
        <p className="text-sm text-slate-600">Analysing the earlier destination…</p>
      )}
      <p role="status" className={failed ? errorStyle : 'text-sm text-slate-600'}>
        {phase === 'loading' && 'Loading page analysis…'}
        {view?.enabled === false && 'AI analysis is not available.'}
        {phase === 'paused' && error === null && 'This is taking longer than usual.'}
        {settled && waited && job?.status === 'succeeded' && 'Analysis finished.'}
        {failed && failureText(job)}
      </p>
      {analysis?.result && <Result result={analysis.result} />}
    </section>
  )
}
