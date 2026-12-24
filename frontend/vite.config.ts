import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import LibrarySkeleton from './src/components/LibrarySkeleton.tsx'
import ReaderSkeleton from './src/components/ReaderSkeleton.tsx'

import { InitialLanding } from './src/pages/Landing.tsx'

const landing = renderToStaticMarkup(createElement(InitialLanding))
const skeleton = renderToStaticMarkup(createElement(ReaderSkeleton))
const profile = renderToStaticMarkup(createElement(LibrarySkeleton, { page: 'recent', profile: true, category: false }))

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, '..', ['HTTP_PORT', 'UI_PORT', 'ARTALK_SERVER'])
  const backend = `http://localhost:${env.HTTP_PORT || '18081'}`
  const page = { target: backend, changeOrigin: false }
  const proxy: Record<string, string | ProxyOptions> = {
    '^/api(?:/|\\?|$)': backend,
    '/doc/': backend,
    // 保留页面请求的 Host。Go 从 /index.html 取得热更新脚本。
    '^/article/[^/?]+(?:\\?|$)': page,
    '^/guestbook/[^/?]+(?:\\?|$)': page,
    '^/(?!(?:account|admin|api|artalk|article|assets|book|books|category|covers|doc|guestbook|mine|recent|review|src)(?:/|\\?|$))[a-z][a-z0-9-]{0,30}[a-z0-9](?:/[a-z0-9-]+(?:/[^/?]+)?)?(?:\\?|$)': page,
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
    plugins: [react(), {
      name: 'static-pages',
      buildStart() {
        if (command === 'build') this.emitFile({ type: 'asset', fileName: 'landing.html', source: landing })
      },
      // 入口模块下载期间也显示同一套骨架，React 挂载时直接接替。
      transformIndexHtml(html, ctx) {
        if (ctx.server && ctx.originalUrl?.split('?')[0] === '/') {
          html = html.replace('<div id="root">', root => root + landing)
        }
        return html.replace('<!--reader-skeleton-->', skeleton).replace('<!--profile-skeleton-->', profile)
      },
    }],
    // 保留按需加载的 WebP 编码器与 WASM 文件之间的相对路径。
    optimizeDeps: { exclude: ['@jsquash/webp'] },
    server: {
      host: 'localhost',
      port: Number(env.UI_PORT || 5174),
      strictPort: true,
      proxy,
    },
    build: { outDir: '../backend/cmd/dist', emptyOutDir: true },
  }
})
