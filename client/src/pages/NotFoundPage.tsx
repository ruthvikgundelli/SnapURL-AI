import { Link } from 'react-router'

export function NotFoundPage() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <title>Page not found | SnapURL-AI</title>
      <h1 className="text-3xl font-bold tracking-tight text-slate-900">Page not found</h1>
      <Link to="/" className="text-slate-700 underline hover:text-slate-900">
        Go to the home page
      </Link>
    </div>
  )
}
