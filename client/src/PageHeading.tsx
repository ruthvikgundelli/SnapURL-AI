import { createContext, useContext, useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useLocation } from 'react-router'

type Shown = { heading: HTMLElement | null; pathname: string }

const LastHeading = createContext<RefObject<Shown | null> | null>(null)

// Remembers the last page heading shown, so PageHeading can tell a page change from the first load.
export function PageHeadings({ children }: { children: ReactNode }) {
  return <LastHeading value={useRef<Shown>(null)}>{children}</LastHeading>
}

const pageStyle = 'text-3xl font-bold tracking-tight text-slate-900'

// A page change doesn't move focus by itself, because the browser never loads a new page.
export function PageHeading({ children, className = pageStyle }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLHeadingElement>(null)
  const lastRef = useContext(LastHeading)
  const { pathname } = useLocation()
  useEffect(() => {
    if (!lastRef) return
    const last = lastRef.current
    // React can keep the same heading element for another page, so the address counts too.
    if (last && (last.heading !== ref.current || last.pathname !== pathname)) ref.current?.focus()
    lastRef.current = { heading: ref.current, pathname }
  }, [lastRef, pathname])
  return <h1 ref={ref} tabIndex={-1} className={className}>{children}</h1>
}
