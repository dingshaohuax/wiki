import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { createServer } from 'vite'

test('站长初始化仅要求用户名、邮箱和验证码，凭证不写入页面', async t => {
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
  const fields = [...form.matchAll(/<input\b[^>]*>/g)].map(m => m[0])
  assert.deepEqual(fields.map(field => field.match(/name="([^"]+)"/)?.[1]), ['username', 'email', 'code'])
  for (const field of fields) assert.match(field, /\brequired\b/)
  assert.match(fields[0], /value=""/)
  assert.match(fields[0], /maxLength="32"/i)
  assert.doesNotMatch(form, /test-secret/)
  for (const url of ['/', '/#test-secret', '/admin/setup']) {
    assert.match(render(url, true), /启动日志/)
    assert.doesNotMatch(render(url, true), /<form/)
  }
  assert.doesNotMatch(render(link, false), /创建站长账号/)
})
