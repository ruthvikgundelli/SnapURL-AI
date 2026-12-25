import { ApiError } from './api.ts'

export const errorStyle = 'text-sm text-red-700'

// The API writes these messages for users. Any other failure gets a fixed text,
// so an unexpected response can't put internal details on the page.
const USER_FACING = [0, 400, 401, 403, 409, 429, 503] // 0: no response, message from api.ts

const isUserFacing = (error: unknown): error is ApiError =>
  error instanceof ApiError && USER_FACING.includes(error.status)

function waitText(seconds: number): string {
  const [amount, unit] = seconds < 60 ? [seconds, 'second'] : [Math.ceil(seconds / 60), 'minute']
  return `Try again in about ${amount} ${unit}${amount === 1 ? '' : 's'}.`
}

export function issueFor(error: unknown, field: string): string | undefined {
  return isUserFacing(error) ? error.issues.find((issue) => issue.path === field)?.message : undefined
}

export function userMessage(error: unknown): string {
  if (!isUserFacing(error)) return 'Something went wrong. Please try again.'
  if (error.status === 429 && error.retryAfterSeconds !== null) {
    return `${error.message}. ${waitText(error.retryAfterSeconds)}`
  }
  return error.message
}
