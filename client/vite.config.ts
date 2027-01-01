import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // In development, forward API calls to the Express server so the browser
    // only talks to one origin (no CORS setup needed).
    proxy: {
      '/api': 'http://localhost:5050',
    },
  },
  test: {
    environment: 'jsdom', // a browser-like page for every test
    setupFiles: ['./src/test-setup.ts'],
    restoreMocks: true,
    unstubGlobals: true,
  },
})
