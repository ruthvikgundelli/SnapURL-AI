import { register } from '../api.ts'
import { AuthForm } from '../auth/AuthForm.tsx'

export function RegisterPage() {
  return (
    <AuthForm
      title="Create an account"
      submitLabel="Create account"
      sendingLabel="Creating account…"
      send={register}
      passwordAutoComplete="new-password"
      passwordMinLength={8}
      passwordHint="Use 8 to 128 characters."
      other={{ question: 'Already have an account?', label: 'Log in', to: '/login' }}
    />
  )
}
