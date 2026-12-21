import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { createServer } from 'vite'

test('只有待初始化站点的完整入口展示邮箱与验证码，凭证不写入页面', async t => {
  const vite = await createServer({
    root: import.meta.dirname + '/..', configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  globalThis.document = { getElementById: () => null }
  t.after(() => { delete globalThis.document })
  const { SiteProvider } = await vite.ssrLoadModule('/src/components/Site.tsx')
  const { default: Setup } = await vite.ssrLoadModule('/src/pages/Setup.tsx')
  const render = (url, setupRequired) => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [url] },
    h(SiteProvider, null, h(Setup, { session: { setupRequired }, error: '' }))))

  const link = '/admin/setup#test-secret'
  const form = render(link, true)
  assert.deepEqual([...form.matchAll(/<input\b[^>]*?name="([^"]+)"/g)].map(m => m[1]), ['email', 'code'])
  assert.doesNotMatch(form, /test-secret/)
  for (const url of ['/', '/#test-secret', '/admin/setup']) {
    assert.match(render(url, true), /启动日志/)
    assert.doesNotMatch(render(url, true), /<form/)
  }
  assert.doesNotMatch(render(link, false), /创建站长账号/)
})
