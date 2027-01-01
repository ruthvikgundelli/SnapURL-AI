import { useEffect, useState } from 'react'

// VoiceOver announces text that is added to a status region, but not a region that appears with its text.
export function LoadingStatus({ children }: { children: string }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 250)
    return () => clearTimeout(timer)
  }, [])
  return <p role="status" className="text-slate-600">{shown && children}</p>
}
