import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', ['HTTP_PORT', 'ARTALK_SERVER'])
  const backend = `http://127.0.0.1:${env.HTTP_PORT || '18081'}`
  const proxy: Record<string, string | ProxyOptions> = { '/api': backend, '/doc/': backend }
  if (env.ARTALK_SERVER) {
    proxy['/artalk/'] = {
      target: new URL(env.ARTALK_SERVER).origin,
      changeOrigin: true,
      rewrite: path => path.slice('/artalk'.length),
      // 本地同源转发时，Wiki 的登录 Cookie 不能发往评论服务。
      bypass(req) { delete req.headers.cookie },
      cookiePathRewrite: '/artalk/',
    }
  }
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5174,
      proxy,
    },
    build: { outDir: '../backend/cmd/dist', emptyOutDir: true },
  }
})
