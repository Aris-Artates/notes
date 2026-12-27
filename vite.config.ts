import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Sotto',
        short_name: 'Sotto',
        description: 'Notes you can write, speak and share. Yours, offline first.',
        theme_color: '#f7f8fa',
        background_color: '#f7f8fa',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [{ name: 'Voice note', url: '/?voice=new' }],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // The guide's pictures are large, so a device keeps only the ones it has shown.
        globIgnores: ['guide/**'],
        runtimeCaching: [{ urlPattern: /\/guide\/[\w-]+\.(gif|png)$/, handler: 'StaleWhileRevalidate', options: { cacheName: 'guide' } }],
        navigateFallback: '/index.html',
      },
    }),
  ],
})
