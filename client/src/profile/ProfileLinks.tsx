import type { ProfileLink } from '../api.ts'

// A new tab, so opening a link from the editor doesn't lose what is typed in the form.
const newTab = { target: '_blank', rel: 'noopener noreferrer' }
// For the public page. No noreferrer, so the owner's analytics show that a click came from there.
const publicLink = { rel: 'nofollow ugc' }

type Props = { links: ProfileLink[]; labelledBy: string; sameTab?: boolean }

// The published links, in the server's order. Titles are plain text, never HTML.
export function ProfileLinks({ links, labelledBy, sameTab = false }: Props) {
  return (
    <ul aria-labelledby={labelledBy} className="flex flex-col gap-3">
      {links.map(({ title, shortUrl, destination }) => (
        <li key={shortUrl} className="flex min-w-0 flex-col gap-1 rounded-md border border-slate-200 bg-white p-4">
          <a href={shortUrl} {...(sameTab ? publicLink : newTab)} className="font-medium wrap-anywhere text-slate-900 underline">
            {title}
          </a>
          {destination && <span className="text-sm break-all text-slate-600">{destination}</span>}
        </li>
      ))}
    </ul>
  )
}
