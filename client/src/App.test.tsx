import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import App from './App.tsx'

test('goes from "Checking API…" to "API online" when the health check succeeds', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'ok' })))
  render(<App />)

  expect(screen.getByRole('status').textContent).toBe('Checking API…')
  expect(await screen.findByText('API online')).toBeTruthy()
})
