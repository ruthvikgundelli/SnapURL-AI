import { ApiError } from './api.ts'

export const errorStyle = 'text-sm text-red-700'

// The API writes these messages for users. Any other failure gets a fixed text,
// so an unexpected response can't put internal details on the page.
const USER_FACING = [0, 400, 401, 403, 409, 429, 503] // 0: no response, message from api.ts

const isUserFacing = (error: unknown): error is ApiError =>
  error instanceof ApiError && USER_FACING.includes(error.status)

// The length only chooses the unit. Rounded up, so nobody is told to try again too early.
export function duration(seconds: number): string {
  let [amount, unit] = [seconds, 'second']
  if (seconds >= 60) [amount, unit] = [Math.ceil(seconds / 60), 'minute']
  if (seconds >= 3600) [amount, unit] = [Math.ceil(seconds / 3600), 'hour']
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`
}

export function issueFor(error: unknown, field: string): string | undefined {
  return isUserFacing(error) ? error.issues.find((issue) => issue.path === field)?.message : undefined
}

export function userMessage(error: unknown): string {
  if (!isUserFacing(error)) return 'Something went wrong. Please try again.'
  if (error.status === 429 && error.retryAfterSeconds !== null) {
    return `${error.message}. Try again in about ${duration(error.retryAfterSeconds)}.`
  }
  return error.message
}
