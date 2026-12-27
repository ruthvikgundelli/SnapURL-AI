import { cleanup, configure, getConfig } from '@testing-library/react'
import { afterEach } from 'vitest'

// Vitest globals are off, so Testing Library can't register this itself.
afterEach(cleanup)

// findBy… and waitFor can return before React has run its effects, so let those finish first.
const { asyncWrapper } = getConfig()
const { setImmediate: nextImmediate } = globalThis as unknown as { setImmediate: (done: () => void) => void }
configure({
  asyncWrapper: async (callback) => {
    const result = await asyncWrapper(callback)
    for (let turn = 0; turn < 5; turn++) await new Promise<void>((resolve) => nextImmediate(resolve))
    return result
  },
})
