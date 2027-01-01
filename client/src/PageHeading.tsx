import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useLocation } from 'react-router'

type Shown = { heading: HTMLElement | null; pathname: string }

const LastHeading = createContext<RefObject<Shown | null> | null>(null)
// Whether a page heading has been shown yet, and the function that records it.
const HeadingShown = createContext<[boolean, (shown: boolean) => void]>([false, () => {}])

// Remembers the last page heading shown, so PageHeading can tell a page change from the first load.
export function PageHeadings({ children }: { children: ReactNode }) {
  return (
    <LastHeading value={useRef<Shown>(null)}>
      <HeadingShown value={useState(false)}>{children}</HeadingShown>
    </LastHeading>
  )
}

const pageStyle = 'text-3xl font-bold tracking-tight text-slate-900'

// keepFocus: the visitor has moved to another control, so the heading must not take focus from it.
type Props = { children: ReactNode; className?: string; keepFocus?: boolean }

// A page change doesn't move focus by itself, because the browser never loads a new page.
export function PageHeading({ children, className = pageStyle, keepFocus = false }: Props) {
  const ref = useRef<HTMLHeadingElement>(null)
  const lastRef = useContext(LastHeading)
  const [, setShown] = useContext(HeadingShown)
  const { pathname } = useLocation()
  useEffect(() => {
    if (!lastRef) return
    const last = lastRef.current
    // React can keep the same heading element for another page, so the address counts too.
    if (!keepFocus && last && (last.heading !== ref.current || last.pathname !== pathname)) ref.current?.focus()
    lastRef.current = { heading: ref.current, pathname }
    setShown(true)
  }, [lastRef, setShown, pathname, keepFocus])
  return <h1 ref={ref} tabIndex={-1} className={className}>{children}</h1>
}

// The first heading doesn't take focus, so an alert announces the error. Later ones do take focus,
// which reads them out, and an alert as well would say it twice. With keepFocus, only an alert can.
export function ErrorHeading(props: Props) {
  const [shown] = useContext(HeadingShown)
  const [isFirst] = useState(!shown) // kept from the first render, because this heading sets shown too
  return (
    <div role={isFirst || props.keepFocus ? 'alert' : undefined}>
      <PageHeading {...props} />
    </div>
  )
}
