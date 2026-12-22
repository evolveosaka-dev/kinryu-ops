/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// GitHub Pages serves the app under /<repo>/ — set BASE_PATH in the deploy workflow.
const base = process.env.BASE_PATH ?? '/'

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon-32.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'],
      manifest: {
        name: '金龍ラーメン専用アプリ',
        short_name: '金龍ラーメン専用アプリ',
        description: '朝礼記録・店舗巡回チェック',
        lang: 'ja',
        theme_color: '#1d4ed8',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [
          // PNGs: Android Chrome needs 192 / 512 to offer 「アプリをインストール」; iPhone uses apple-touch-icon.png.
          // Raise ?v= (here and in index.html) when the images change, so phones do not keep the cached icon.
          { src: 'icon-192.png?v=2', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-512.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: `${base}index.html`,
        // web push: show the notification and open the app on tap (public/push-sw.js)
        importScripts: ['push-sw.js'],
        // never cache Supabase API responses in the service worker
        runtimeCaching: [],
      },
    }),
  ],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'supabase/tests/**/*.test.ts'],
  },
})
