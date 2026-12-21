import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { createServer } from 'vite'

test('会话和页面模块就绪后，获取资料期间继续保留同样的横幅、导航和列表占位', async t => {
  const vite = await createServer({
    root: import.meta.dirname + '/..', configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => vite.close())
  globalThis.document = { getElementById: () => null }
  t.after(() => { delete globalThis.document })
  const { SiteProvider } = await vite.ssrLoadModule('/src/components/Site.tsx')
  const { default: Library } = await vite.ssrLoadModule('/src/pages/Library.tsx')
  const { default: LibrarySkeleton } = await vite.ssrLoadModule('/src/components/LibrarySkeleton.tsx')

  for (const [page, username, categoryId, content] of [
    ['recent', 'author', undefined, 'recent-entry'],
    ['recent', '', undefined, 'recent-entry'],
    ['books', 'author', undefined, 'books'],
    ['books', 'author', '7', 'books'],
    ['guestbook', 'author', undefined, 'guestbook-skeleton'],
  ]) {
    const profile = !!username && !categoryId
    const fallback = renderToStaticMarkup(h(LibrarySkeleton, { page, profile, category: !!categoryId }))
    const pending = renderToStaticMarkup(h(MemoryRouter, null, h(SiteProvider, null,
      h(Library, { username, page, categoryId, session: { userId: 0 }, search: '', dark: false }))))
    assert.equal(pending, fallback)
    assert.equal(pending.includes('profile-avatar'), profile)
    assert.ok(pending.includes(categoryId ? 'class="manage"' : 'class="categories"'))
    assert.ok(pending.includes('class="' + content + '"'))
    assert.doesNotMatch(pending, /class="empty"|<a\b|<button\b/)
  }
})
