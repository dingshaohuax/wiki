import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', ['HTTP_PORT', 'UI_PORT', 'ARTALK_SERVER'])
  const backend = `http://localhost:${env.HTTP_PORT || '18081'}`
  const proxy: Record<string, string | ProxyOptions> = {
    '/api': backend,
    '/doc/': backend,
    // 只代理文档页，保留浏览器的 Host。Go 从 /index.html 取得热更新脚本。
    '^/book/[^/?]+/[^/?]+(?:\\?|$)': { target: backend, changeOrigin: false },
  }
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
      host: 'localhost',
      port: Number(env.UI_PORT || 5174),
      strictPort: true,
      proxy,
    },
    build: { outDir: '../backend/cmd/dist', emptyOutDir: true },
  }
})
