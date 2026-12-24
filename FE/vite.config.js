import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
// API_PROXY_TARGET lets the end-to-end stack point the dev/preview proxy at its own API.
const api = process.env.API_PROXY_TARGET || 'http://localhost:5001'

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // Same-origin /api in dev so the httpOnly refresh cookie works without CORS tricks.
  server: { port: 5173, proxy: { '/api': api, '/uploads': api, '/sitemap.xml': { target: api, rewrite: () => '/api/seo/sitemap.xml' }, '/socket.io': { target: api, ws: true } } },
  build: {
    // Off for deploys (they would be public); BUILD_SOURCEMAP=true makes hidden maps for error triage.
    sourcemap: loadEnv(mode, '.', 'BUILD_').BUILD_SOURCEMAP === 'true' ? 'hidden' : false,
    rollupOptions: {
      output: {
        // React + router change rarely, so they get their own long-cached chunk.
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler|react-router)\//.test(id)) return 'react'
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.js'],
    css: false,
    include: ['src/**/*.test.{js,jsx}'],
    testTimeout: 15000,
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/test/**', 'src/**/*.test.*', 'src/pages/Styleguide.jsx'],
      // Measured 2026-12-14: 75.6 / 68.9 / 68.8 / 78.6. Gates sit a little below so CI catches drops.
      thresholds: { statements: 73, branches: 66, functions: 66, lines: 76 },
    },
  },
}))
