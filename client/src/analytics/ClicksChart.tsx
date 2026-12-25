import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Interval, Report } from '../api.ts'
import { formatDate } from './useAnalytics.ts'

const CROWDED = 90 // more bars than this are too thin to tell apart on a phone
const slate = { fill: '#475569', fontSize: 12 }

function fullLabel(date: string, interval: Interval): string {
  if (interval === 'month') return formatDate(date, { month: 'long', year: 'numeric' })
  return interval === 'week' ? `Week of ${formatDate(date)}` : formatDate(date)
}

const shortLabel = (date: string, interval: Interval) =>
  formatDate(date, interval === 'month' ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' })

type Props = { series: Report['series']; interval: Interval }

function Chart({ series, interval }: Props) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={series} title={`Clicks by ${interval}`} margin={{ top: 8, right: 0, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="#e2e8f0" />
        <XAxis
          dataKey="date"
          tickFormatter={(date: string) => shortLabel(date, interval)}
          tick={slate}
          tickLine={false}
          stroke="#cbd5e1"
          minTickGap={24}
        />
        <YAxis allowDecimals={false} tick={slate} tickLine={false} axisLine={false} width="auto" />
        <Tooltip
          labelFormatter={(date) => fullLabel(String(date), interval)}
          itemStyle={{ color: '#0f172a' }}
          cursor={{ fill: '#f1f5f9' }}
          isAnimationActive={false}
        />
        <Bar dataKey="clicks" name="Clicks" fill="#2563eb" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  )
}

function Table({ series, interval }: Props) {
  return (
    <details className="text-sm text-slate-700">
      <summary className="cursor-pointer">Show as table</summary>
      {/* Focusable, so the keyboard can scroll it. */}
      <div role="region" aria-label="Clicks table" tabIndex={0} className="mt-3 max-h-80 overflow-y-auto">
        <table className="w-full text-left">
          <caption className="pb-2 text-left">Clicks by {interval}</caption>
          <thead>
            <tr>
              <th scope="col" className="py-1">Date</th>
              <th scope="col" className="py-1 text-right">Clicks</th>
            </tr>
          </thead>
          <tbody>
            {series.map(({ date, clicks }) => (
              <tr key={date} className="border-t border-slate-200">
                <td className="py-1">{fullLabel(date, interval)}</td>
                <td className="py-1 text-right">{clicks.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export function ClicksChart({ series, interval }: Props) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="text-xl font-bold text-slate-900">Clicks by {interval}</h2>
      <Chart series={series} interval={interval} />
      {interval !== 'day' && (
        <p className="text-sm text-slate-600">
          The first and last {interval} can be partial. Only clicks inside the period are counted.
        </p>
      )}
      {interval === 'day' && series.length > CROWDED && (
        <p className="text-sm text-slate-600">Grouping by week or month makes a period this long easier to read.</p>
      )}
      <Table series={series} interval={interval} />
    </section>
  )
}
