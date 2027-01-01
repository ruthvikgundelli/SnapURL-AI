import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ApiError, getProfile, saveProfile, type OwnProfile, type Profile } from '../api.ts'
import { useSession } from '../auth/session-context.ts'

export type ProfileForm = { username: string; displayName: string; bio: string; isPublic: boolean }
type Load = { name: 'loading' | 'ready' } | { name: 'error'; error: unknown }
type Outcome = { name: 'saved' | 'changed-elsewhere' } | { name: 'failed'; error: unknown }

const toForm = (profile: Profile | null): ProfileForm => ({
  username: profile?.username ?? '',
  displayName: profile?.displayName ?? '',
  bio: profile?.bio ?? '',
  isPublic: profile?.isPublic ?? false,
})

// Fields the user changed since `base` keep their value. The others take the newer one.
const keepEdits = (form: ProfileForm, base: ProfileForm, newer: ProfileForm): ProfileForm => ({
  username: form.username === base.username ? newer.username : form.username,
  displayName: form.displayName === base.displayName ? newer.displayName : form.displayName,
  bio: form.bio === base.bio ? newer.bio : form.bio,
  isPublic: form.isPublic === base.isPublic ? newer.isPublic : form.isPublic,
})

// Whether something changed since `base` that the form doesn't show.
const hasUnseenChange = (form: ProfileForm, base: ProfileForm, latest: ProfileForm) =>
  (Object.keys(base) as (keyof ProfileForm)[]).some((key) => latest[key] !== base[key] && latest[key] !== form[key])

export function useProfile() {
  // RequireSession shows the page only when logged in, and removes it while the session is checked again.
  const { session, retry: checkSessionAgain } = useSession()
  const userId = session.status === 'logged-in' ? session.user.id : null
  const [load, setLoad] = useState<Load>({ name: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [own, setOwn] = useState<OwnProfile | null>(null)
  const [form, setForm] = useState<ProfileForm>(toForm(null))
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const shown = useRef(false)

  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])

  // All tabs share one login, so an answer can be about another account than this page.
  // False means stop: the page is gone, or is about to be replaced by the other account's.
  const isForThisPage = (answer: OwnProfile) => {
    if (!shown.current) return false
    if (answer.userId !== userId) checkSessionAgain()
    return answer.userId === userId
  }

  // An effect event, so that only `attempt` loads again: loading replaces what is typed.
  const showLoaded = useEffectEvent((answer: OwnProfile) => {
    if (!isForThisPage(answer)) return
    setOwn(answer)
    setForm(toForm(answer.profile))
    setLoad({ name: 'ready' })
  })

  useEffect(() => {
    const controller = new AbortController()
    getProfile(controller.signal)
      .then((answer) => {
        if (!controller.signal.aborted) showLoaded(answer)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoad({ name: 'error', error })
      })
    return () => controller.abort()
  }, [attempt])

  const accept = (answer: OwnProfile, base: ProfileForm, name: 'saved' | 'changed-elsewhere') => {
    setOwn(answer)
    setForm((current) => keepEdits(current, base, toForm(answer.profile)))
    setOutcome({ name })
  }

  // Looks at the latest profile before sending, for an early answer. Only the server can rule out
  // a change after that: it then answers 412. A refused save is never sent again by itself.
  const sendForm = async (loaded: OwnProfile) => {
    const base = toForm(loaded.profile)
    const latest = await getProfile()
    if (!isForThisPage(latest)) return
    if (hasUnseenChange(form, base, toForm(latest.profile))) return accept(latest, base, 'changed-elsewhere')
    try {
      const { userId, profile } = latest
      accept(await saveProfile({ ...form, basedOn: { userId, profile } }), form, 'saved')
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 412)) throw error
      const newest = await getProfile()
      if (isForThisPage(newest)) accept(newest, base, 'changed-elsewhere')
    }
  }

  const save = async () => {
    if (saving || own === null) return
    setSaving(true)
    setOutcome(null)
    await sendForm(own).catch((error: unknown) => setOutcome({ name: 'failed', error }))
    setSaving(false)
  }

  const retry = () => {
    if (load.name === 'loading') return
    setLoad({ name: 'loading' })
    setAttempt((n) => n + 1)
  }

  const change = (changes: Partial<ProfileForm>) => setForm((current) => ({ ...current, ...changes }))

  return { load, retried: attempt > 0, retry, own, form, change, saving, outcome, save }
}
