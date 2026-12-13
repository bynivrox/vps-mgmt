import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In development the C# backend runs on https://localhost:5443 (dotnet watch); the SPA proxies to it so the
// auth cookie stays first-party. In production the backend serves the built files from wwwroot.
const backend = { target: 'https://localhost:5443', changeOrigin: true, secure: false }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  server: {
    port: 5173,
    proxy: { '/api': backend, '/auth': backend, '/login': backend },
  },
})
