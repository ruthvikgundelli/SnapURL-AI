import { Link } from 'react-router'
import { AnalyticsReport } from '../analytics/AnalyticsReport.tsx'
import { BreakdownList } from '../analytics/BreakdownList.tsx'
import { getAccountAnalytics, type AccountReport } from '../api.ts'
import { PageHeading } from '../PageHeading.tsx'

function TopLinks({ report }: { report: AccountReport }) {
  const rows = report.topLinks.map(({ id, code, originalUrl, clicks }) => ({
    key: id,
    clicks,
    label: (
      <>
        <p className="font-medium text-slate-900">
          <Link to={`/links/${encodeURIComponent(id)}/analytics`} className="underline">{code}</Link>
        </p>
        <a href={originalUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-slate-900">
          {originalUrl}
        </a>
      </>
    ),
  }))
  return <BreakdownList title="Top links" rows={rows} total={report.totals.inRange} />
}

export function DashboardPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <title>Dashboard | SnapURL-AI</title>
      <PageHeading>Dashboard</PageHeading>
      <AnalyticsReport load={getAccountAnalytics}>{(report) => <TopLinks report={report} />}</AnalyticsReport>
    </div>
  )
}
