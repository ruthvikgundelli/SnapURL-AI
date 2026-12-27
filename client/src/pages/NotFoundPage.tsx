import { Link } from 'react-router'
import { PageHeading } from '../PageHeading.tsx'

export function NotFoundPage() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <title>Page not found | SnapURL-AI</title>
      <PageHeading>Page not found</PageHeading>
      <Link to="/" className="text-slate-700 underline hover:text-slate-900">
        Go to the home page
      </Link>
    </div>
  )
}
