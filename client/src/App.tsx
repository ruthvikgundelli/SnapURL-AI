import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router'
import { Layout } from './Layout.tsx'
import { ErrorHeading } from './PageHeading.tsx'
import { RequireSession } from './auth/RequireSession.tsx'
import { LandingPage } from './pages/LandingPage.tsx'
import { LinksPage } from './pages/LinksPage.tsx'
import { LoginPage } from './pages/LoginPage.tsx'
import { NotFoundPage } from './pages/NotFoundPage.tsx'
import { ProfilePage } from './pages/ProfilePage.tsx'
import { PublicProfilePage } from './pages/PublicProfilePage.tsx'
import { RegisterPage } from './pages/RegisterPage.tsx'

function PageLoadError() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <title>This page didn't load | SnapURL-AI</title>
      <ErrorHeading>This page didn't load</ErrorHeading>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
      >
        Reload page
      </button>
    </div>
  )
}

// lazy() passes a rejected import to an Error Boundary, so a failed download becomes a page instead.
const showLoadError = () => ({ default: PageLoadError })
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage.tsx').then((page) => ({ default: page.DashboardPage })).catch(showLoadError),
)
const LinkAnalyticsPage = lazy(() =>
  import('./pages/LinkAnalyticsPage.tsx').then((page) => ({ default: page.LinkAnalyticsPage })).catch(showLoadError),
)

const loading = (
  <>
    <title>Loading | SnapURL-AI</title>
    <p role="status" className="p-6 text-center text-slate-600">Loading…</p>
  </>
)

function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/u/:username" element={<PublicProfilePage />} />
        <Route element={<RequireSession />}>
          <Route path="/dashboard" element={<Suspense fallback={loading}><DashboardPage /></Suspense>} />
          <Route path="/links" element={<LinksPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/links/:id/analytics" element={<Suspense fallback={loading}><LinkAnalyticsPage /></Suspense>} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}

export default App
