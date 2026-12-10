// SPDX-License-Identifier: Apache-2.0
/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The demo server (apps/server) listens on 8787 by default.
// Override with AEVUM_API_PORT=9000 or a full AEVUM_API_URL=http://host:port.
const apiTarget = process.env.AEVUM_API_URL ?? `http://localhost:${process.env.AEVUM_API_PORT ?? '8787'}`

export default defineConfig({
  // GitHub Pages serves the static preview under /<repo>/ (set by the Pages workflow).
  base: process.env.PAGES_BASE ?? '/',
  plugins: [react()],
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
  preview: {
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
