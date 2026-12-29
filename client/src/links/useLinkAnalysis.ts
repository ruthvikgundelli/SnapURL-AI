import { useEffect, useEffectEvent, useState } from 'react'
import { ApiError, getAnalysis, requestAnalysis, type AnalysisView } from '../api.ts'

// loading: nothing to show yet. busy: sending, or waiting for a job. paused: a job may still be
// running, but this page has stopped asking.
type Phase = 'loading' | 'busy' | 'ready' | 'paused'

const POLL_MS = 2000
const WATCH_MS = 120_000

const isActive = ({ enabled, analysis }: AnalysisView) =>
  enabled && (analysis?.job.status === 'queued' || analysis?.job.status === 'running')

// `onNotFound` runs when the link is gone.
export function useLinkAnalysis(linkId: string, onNotFound: () => void) {
  const [view, setView] = useState<AnalysisView | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<unknown>(null)
  const [waited, setWaited] = useState(false) // for a job, while this page was open
  // A new object reads again, and follows an active job for up to two minutes.
  const [watch, setWatch] = useState({})

  const fail = (failure: unknown, next: Phase) => {
    if (failure instanceof ApiError && failure.status === 404) return onNotFound()
    setError(failure)
    setPhase(next)
  }
  const failRead = useEffectEvent((failure: unknown) => fail(failure, 'paused'))

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const endsAt = performance.now() + WATCH_MS
    let timer: number | undefined
    const read = async () => {
      try {
        const next = await getAnalysis(linkId, signal)
        if (signal.aborted) return
        setView(next)
        if (!isActive(next)) return setPhase('ready')
        setWaited(true)
        if (performance.now() >= endsAt) return setPhase('paused')
        setPhase('busy')
        // Only after an answer, so two reads never overlap.
        timer = window.setTimeout(read, POLL_MS)
      } catch (failure) {
        if (!signal.aborted) failRead(failure)
      }
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [linkId, watch])

  const readAgain = () => {
    setPhase('busy')
    setError(null)
    setWatch({})
  }

  // In the click handler, not in an effect: React may run an effect again, and that would use up
  // another of today's analyses.
  const start = async () => {
    if (phase === 'busy') return
    setPhase('busy')
    setError(null)
    try {
      setView(await requestAnalysis(linkId))
      setWaited(true)
      setWatch({})
    } catch (failure) {
      fail(failure, 'ready')
    }
  }

  return { view, phase, error, waited, start, readAgain }
}
