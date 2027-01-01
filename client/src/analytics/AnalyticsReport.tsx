import { useRef, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router'
import { ApiError, type Interval, type Report } from '../api.ts'
import { errorStyle, userMessage } from '../form-errors.ts'
import { BreakdownList } from './BreakdownList.tsx'
import { ClicksChart } from './ClicksChart.tsx'
import { formatDate, useAnalytics, type LoadReport } from './useAnalytics.ts'

const buttonStyle = 'rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500'
const labelStyle = 'flex flex-col gap-1 text-sm font-medium text-slate-700'
const selectStyle = 'rounded-md border border-slate-500 bg-white px-3 py-2 text-slate-900'

// A 400 here is about our own query, so its message means nothing to the user.
const reportMessage = (error: unknown) =>
  userMessage(error instanceof ApiError && error.status === 400 ? null : error)

function summary({ totals: { inRange }, range }: Report): string {
  const clicks = `${inRange.toLocaleString()} ${inRange === 1 ? 'click' : 'clicks'}`
  return `${clicks} from ${formatDate(range.from)} to ${formatDate(range.to)} (${range.timeZone})`
}

type ControlsProps = Pick<ReturnType<typeof useAnalytics>, 'request' | 'change' | 'refresh'> & {
  loading: boolean
  refreshRef: RefObject<HTMLButtonElement | null>
}

function Controls({ request, change, refresh, loading, refreshRef }: ControlsProps) {
  return (
    <div className="flex flex-wrap items-end gap-4">
      <label className={labelStyle}>
        Period
        <select
          value={request.days}
          onChange={(event) => change({ days: Number(event.target.value) })}
          className={selectStyle}
        >
          {[7, 30, 90, 365].map((days) => (
            <option key={days} value={days}>Last {days} days</option>
          ))}
        </select>
      </label>
      <label className={labelStyle}>
        Group by
        <select
          value={request.interval}
          onChange={(event) => change({ interval: event.target.value as Interval })}
          className={selectStyle}
        >
          <option value="day">Day</option>
          <option value="week">Week</option>
          <option value="month">Month</option>
        </select>
      </label>
      {/* Not `disabled`, which would drop the focus that Retry moves here. */}
      <button
        ref={refreshRef}
        type="button"
        onClick={refresh}
        aria-disabled={loading}
        className={`${buttonStyle} aria-disabled:bg-slate-900 aria-disabled:text-slate-400`}
      >
        Refresh
      </button>
    </div>
  )
}

function Total({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-slate-200 bg-white p-4">
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="text-3xl font-bold text-slate-900">{value.toLocaleString()}</dd>
    </div>
  )
}

function Breakdowns({ report }: { report: Report }) {
  const total = report.totals.inRange
  const byName = (items: Report['devices']) => items.map(({ name, clicks }) => ({ key: name, label: name, clicks }))
  const referrers = report.referrers.map(({ referrer, clicks }) => ({
    key: referrer ?? '',
    label: referrer ?? 'Direct or unknown',
    clicks,
  }))
  if (report.otherReferrerClicks > 0) {
    referrers.push({ key: 'other', label: 'Other referrers', clicks: report.otherReferrerClicks })
  }
  return (
    <div className="grid gap-8 sm:grid-cols-2">
      <BreakdownList title="Referrers" rows={referrers} total={total} />
      <BreakdownList title="Devices" rows={byName(report.devices)} total={total} />
      <BreakdownList title="Browsers" rows={byName(report.browsers)} total={total} />
    </div>
  )
}

function ReportBody({ report, children }: { report: Report; children: ReactNode }) {
  const { totals } = report
  if (totals.allTime === 0) {
    return (
      <p className="text-slate-700">
        No clicks yet. Share a short link to see activity here.{' '}
        <Link to="/links" className="underline hover:text-slate-900">My Links</Link>
      </p>
    )
  }
  return (
    <>
      <dl className="grid gap-4 sm:grid-cols-2">
        <Total label="Clicks in this period" value={totals.inRange} />
        <Total label="All-time clicks" value={totals.allTime} />
      </dl>
      {totals.inRange === 0 ? (
        <p className="text-slate-700">No clicks in this period.</p>
      ) : (
        <>
          <ClicksChart series={report.series} interval={report.range.interval} />
          {children}
          <Breakdowns report={report} />
        </>
      )}
      <p className="text-sm text-slate-600">
        Clicks are counted on a best effort basis. New ones take about a second to appear.
      </p>
    </>
  )
}

type Props<T extends Report> = {
  load: LoadReport<T>
  children: (report: T) => ReactNode // the sections only this page has
}

export function AnalyticsReport<T extends Report>({ load, children }: Props<T>) {
  const { request, result, usingUtcInstead, change, refresh } = useAnalytics(load)
  const refreshRef = useRef<HTMLButtonElement>(null)
  const retry = () => {
    refresh()
    refreshRef.current?.focus() // Retry is about to disappear
  }
  return (
    <>
      <Controls request={request} change={change} refresh={refresh} loading={!result} refreshRef={refreshRef} />
      {usingUtcInstead && (
        <p className="text-sm text-slate-600">Your timezone isn't supported, so dates are shown in UTC.</p>
      )}
      <p role="status" className="text-slate-600">
        {!result && 'Loading analytics…'}
        {result?.report && summary(result.report)}
      </p>
      {result?.report && <ReportBody report={result.report}>{children(result.report)}</ReportBody>}
      {result && !result.report && (
        <>
          <p role="alert" className={errorStyle}>{reportMessage(result.error)}</p>
          <button type="button" onClick={retry} className={`self-start ${buttonStyle}`}>Retry</button>
        </>
      )}
    </>
  )
}
