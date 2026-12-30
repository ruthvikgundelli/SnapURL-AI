import type { ProfileLink } from '../api.ts'

// The published links, in the server's order. Titles are plain text, never HTML.
export function ProfileLinks({ links, labelledBy }: { links: ProfileLink[]; labelledBy: string }) {
  return (
    <ul aria-labelledby={labelledBy} className="flex flex-col gap-3">
      {links.map(({ title, shortUrl, destination }) => (
        <li key={shortUrl} className="flex min-w-0 flex-col gap-1 rounded-md border border-slate-200 bg-white p-4">
          {/* A new tab, so opening a link doesn't lose what is typed in the form. */}
          <a href={shortUrl} target="_blank" rel="noopener noreferrer" className="font-medium wrap-anywhere text-slate-900 underline">
            {title}
          </a>
          {destination && <span className="text-sm break-all text-slate-600">{destination}</span>}
        </li>
      ))}
    </ul>
  )
}
