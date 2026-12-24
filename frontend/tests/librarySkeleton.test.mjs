import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { createServer } from 'vite'

function checkShare(html, visible) {
  const buttons = html.match(/<button\b[^>]*class="share-profile"[^>]*>/g) ?? []
  assert.equal(buttons.length, visible ? 1 : 0)
  if (!visible) return
  assert.match(buttons[0], /aria-label="分享主页"/)
  assert.doesNotMatch(buttons[0], /\b(?:inert|disabled)\b/)
  assert.match(html, /class="profile-title">.*?<\/(?:h1|span)><button\b[^>]*class="share-profile"[^>]*><svg\b/)
}

function checkRecent(html, showAuthor = false) {
  const list = html.match(/<ul class="recent-docs" aria-hidden="true" aria-busy="true">(.*?)<\/ul>/)?.[1]
  assert.ok(list)
  const rows = list.match(/<li>.*?<\/li>/g)
  assert.equal(rows.length, 5)
  assert.ok(rows.some(row => row.includes('class="recent-thumbnail skeleton"')))
  assert.ok(rows.some(row => !row.includes('recent-thumbnail')))
  assert.doesNotMatch(list, /<img\b|<a\b/)
  for (const row of rows) {
    assert.match(row, /<h2>.*<p data-excerpt="\w+">(?:<span class="skeleton"><\/span>){3}<\/p>/)
    const meta = row.match(/<div class="post-meta">(.*?)<\/div>/)[1]
    assert.equal(meta.match(/<span>/g).length, showAuthor ? 3 : 2)
  }
}

function checkCatalog(html, category = false) {
  const groups = category ? 1 : 2
  assert.match(html, /class="books book-groups" role="status" aria-label="正在加载知识库" aria-busy="true"/)
  assert.equal((html.match(/class="book-group"/g) ?? []).length, groups)
  assert.equal((html.match(/class="markdown-description compact"/g) ?? []).length, category ? 0 : groups)
  assert.equal((html.match(/class="standalone-docs"/g) ?? []).length, groups)
  assert.equal((html.match(/class="cover skeleton"/g) ?? []).length, 2)
  assert.ok(html.includes('class="book-title"><span class="skeleton"'))
  if (!category) assert.equal((html.match(/<header><h2><b class="skeleton"/g) ?? []).length, groups)
}

function checkGuestbook(html) {
  assert.match(html, /class="guestbook-skeleton" role="status" aria-label="正在加载留言" aria-busy="true"/)
  assert.match(html, /class="guestbook-fields">.*class="guestbook-name">.*class="guestbook-email">/)
  assert.match(html, /class="guestbook-message">.*class="guestbook-tools">.*class="skeleton guestbook-send"/)
  assert.doesNotMatch(html, /<(?:input|textarea)\b|发表留言/)
}

test('个人导航在首屏即可用，资料请求期间保留当前栏目、查询参数和列表占位', async t => {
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

  const initial = renderToStaticMarkup(h(LibrarySkeleton, { page: 'recent', profile: true, category: false }))
  assert.match(initial, /class="share-profile"[^>]*><svg\b/)
  assert.match(initial, /<template id="initial-create"><div class="library-create" inert=""/)
  assert.match(initial, /<template data-view="books"><div [^>]*class="library-filters" inert=""/)
  checkRecent(initial)
  checkCatalog(initial)
  checkGuestbook(initial)
  for (const [view, name] of [['recent', '最近'], ['books', '知识库'], ['guestbook', '留言板']]) {
    assert.ok(initial.includes('data-view="' + view + '">' + name + '</a>'))
    assert.ok(initial.includes('<template data-view="' + view + '">'))
  }

  for (const [page, username, categoryId, content, guestbook = false] of [
    ['recent', 'author', undefined, 'recent-entry', true],
    ['recent', 'author', undefined, 'recent-entry', false],
    ['recent', '', undefined, 'recent-entry'],
    ['books', 'author', undefined, 'books book-groups', true],
    ['books', 'author', '7', 'books book-groups'],
    ['guestbook', 'author', undefined, 'guestbook-skeleton'],
    ['guestbook', '', undefined, 'guestbook-skeleton', true],
  ]) {
    const profile = !!username && !categoryId
    const from = page === 'recent' ? '/author?q=go' : page === 'books' ? '/author?view=books&kind=book' : '/guestbook/author'
    const router = { initialEntries: [from] }
    const session = guestbook ? { userId: 0, artalkServer: '/artalk', artalkSite: 'Wiki' } : { userId: 0 }
    const fallback = renderToStaticMarkup(h(MemoryRouter, router,
      h(LibrarySkeleton, { page, username, profile, category: !!categoryId, from, guestbook })))
    const pending = renderToStaticMarkup(h(MemoryRouter, router, h(SiteProvider, null,
      h(Library, { username, page, categoryId, session, search: '', dark: false }))))
    assert.equal(pending, fallback)
    assert.equal(pending.includes('profile-avatar'), profile)
    assert.ok(pending.includes(categoryId ? 'class="manage"' : 'class="categories"'))
    assert.ok(pending.includes('class="' + content + '"'))
    assert.doesNotMatch(pending, /class="empty"/)
    assert.doesNotMatch(pending, /写文档|新建手册|新建分类/)
    assert.equal(pending.includes('class="library-filters"'), page === 'books')
    if (page === 'recent') checkRecent(pending, !username)
    if (page === 'guestbook') checkGuestbook(pending)
    if (page === 'books') {
      checkCatalog(pending, !!categoryId)
      assert.match(pending, /value="book" aria-pressed="true">仅手册/)
      assert.match(pending, /value="" aria-pressed="false">全部/)
      assert.match(pending, /value="document" aria-pressed="false">仅独立文档/)
    }
    if (profile) {
      assert.match(pending, /<nav aria-label="个人主页导航"/)
      assert.ok(pending.includes('href="' + (page === 'recent' ? '/author?q=go' : '/author') + '"'))
      assert.ok(pending.includes('href="/author?view=books' + (page === 'books' ? '&amp;kind=book' : '') + '"'))
      assert.equal(pending.includes('href="/guestbook/author"'), guestbook || page === 'guestbook')
      const active = pending.match(/<a [^>]*aria-current="page"[^>]*>([^<]+)<\/a>/g)
      assert.equal(active?.length, 1)
      assert.ok(active[0].includes({ recent: '最近', books: '知识库', guestbook: '留言板' }[page]))
    } else assert.doesNotMatch(pending, /<a\b/)
    checkShare(pending, profile)
  }

  const session = { userId: 42, username: 'author' }
  const { syncHomeAction } = await vite.ssrLoadModule('/src/api/homeAction.ts')
  const cache = new Map()
  globalThis.window = { localStorage: { getItem: key => cache.get(key), setItem: (key, value) => cache.set(key, value) } }
  t.after(() => { delete globalThis.window })
  syncHomeAction(session)
  const fallback = (username, current) => renderToStaticMarkup(h(MemoryRouter, null,
    h(LibrarySkeleton, { username, session: current, page: 'books', profile: true, category: false })))
  assert.match(fallback('author'), /class="library-create" inert=""/)
  assert.doesNotMatch(fallback('author'), /id="library-new"/)
  assert.doesNotMatch(fallback('other'), /写文档/)
  assert.doesNotMatch(fallback('author', { userId: 0 }), /写文档/)
  assert.doesNotMatch(fallback('author', { userId: 7, username: 'other' }), /写文档/)
  for (const [username, categoryId, own] of [['author', undefined, true], ['author', '7', false], ['other', undefined, false]]) {
    const pending = renderToStaticMarkup(h(MemoryRouter, null, h(SiteProvider, null,
      h(Library, { username, page: 'books', categoryId, session, search: '', dark: false }))))
    assert.equal(pending.includes('写文档'), own)
    if (own) {
      assert.match(pending, /class="library-create"><button class="btn primary">/)
      assert.ok(pending.includes('id="library-new"'))
    }
  }
  delete globalThis.window

  const { syncProfilePreview } = await vite.ssrLoadModule('/src/pages/profilePreview.ts')
  const storage = new Map()
  globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }
  t.after(() => { delete globalThis.localStorage })
  syncProfilePreview('author', {
    username: 'author', nickname: '作者甲', bio: '**介绍**<img src=x>', avatar: 'https://example.com/a.png',
    banner: '/api/assets/profile-banner/1-sky.webp', id: 42,
  })
  for (const [username, categoryId, visible] of [['author', undefined, true], ['author', '7', false], ['other', undefined, false]]) {
    const fallback = renderToStaticMarkup(h(MemoryRouter, null,
      h(LibrarySkeleton, { page: 'recent', username, profile: !categoryId, category: !!categoryId })))
    const pending = renderToStaticMarkup(h(MemoryRouter, null, h(SiteProvider, null,
      h(Library, { username, page: 'recent', categoryId, session: { userId: 42 }, search: '', dark: false }))))
    for (const html of [fallback, pending]) {
      checkShare(html, !categoryId)
      for (const value of ['作者甲', '介绍', 'https://example.com/a.png', '/api/assets/profile-banner/1-sky.webp']) {
        assert.equal(html.includes(value), visible)
      }
      assert.doesNotMatch(html, /<img src=x>|写文档|新建手册|篇文档/)
    }
    if (visible) assert.ok(pending.includes('<strong>介绍</strong>'))
  }
})
