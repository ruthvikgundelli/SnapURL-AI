import type { ReactNode } from 'react'

export type Row = { key: string; label: ReactNode; clicks: number }

function share(clicks: number, total: number): string {
  const percent = Math.round((clicks / total) * 100)
  return percent === 0 && clicks > 0 ? '<1%' : `${percent}%`
}

// `total` is the clicks in the whole period, so shares are of all clicks and not only of these rows.
export function BreakdownList({ title, rows, total }: { title: string; rows: Row[]; total: number }) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="text-xl font-bold text-slate-900">{title}</h2>
      <ul className="flex flex-col gap-3">
        {rows.map(({ key, label, clicks }) => (
          <li key={key} className="flex flex-col gap-1 text-sm text-slate-700">
            <div className="flex items-baseline justify-between gap-4">
              <div className="min-w-0 break-all">{label}</div>
              <span className="shrink-0 text-slate-900">
                {clicks.toLocaleString()} ({share(clicks, total)})
              </span>
            </div>
            <div aria-hidden="true" className="h-1.5 rounded-full bg-slate-200">
              <div className="h-full rounded-full bg-blue-600" style={{ width: `${(clicks / total) * 100}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
