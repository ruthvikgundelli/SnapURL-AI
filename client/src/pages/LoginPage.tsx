import { login } from '../api.ts'
import { AuthForm } from '../auth/AuthForm.tsx'

export function LoginPage() {
  return (
    <AuthForm
      title="Log in"
      submitLabel="Log in"
      sendingLabel="Logging in…"
      send={login}
      passwordAutoComplete="current-password"
      other={{ question: 'New here?', label: 'Create an account', to: '/register' }}
    />
  )
}
