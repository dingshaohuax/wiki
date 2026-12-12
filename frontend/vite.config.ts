import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const port = loadEnv(mode, '..', 'HTTP_PORT').HTTP_PORT || '18081'
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5174,
      proxy: { '/api': `http://127.0.0.1:${port}` },
    },
    build: { outDir: '../backend/cmd/dist', emptyOutDir: true },
  }
})
