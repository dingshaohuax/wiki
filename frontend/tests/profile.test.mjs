import assert from 'node:assert/strict'
import test from 'node:test'
import { createMemoryRouter } from 'react-router'
import { profileBooksURL } from '../src/api/wiki.ts'
import { bookURL, documentURL, scrollKey } from '../src/api/paths.ts'

test('切换栏目沿用点击时的高度，文档、分类和其他作者的滚动位置互不影响', async t => {
  const router = createMemoryRouter([
    ...['/recent', '/books', '/category/:categoryId', '/:username', '/guestbook/:username'].map(path => ({ path, handle: 'library' })),
    { path: '/article/:id' },
  ], { initialEntries: ['/alice'] })
  t.after(() => router.dispose())
  let y = 0
  router.enableScrollRestoration({}, () => y, scrollKey)
  async function visit(scrollY, url, expected) {
    y = scrollY
    await router.navigate(url)
    assert.equal(router.state.restoreScrollPosition, expected, url)
  }
  await visit(185, '/alice?view=books', 185)
  await visit(62, '/alice', 62)
  await visit(0, '/alice?view=books', 0)
  await visit(95, '/guestbook/alice', 95)
  await visit(12, '/alice', 12)
  await visit(1400, '/article/8', null)
  await visit(360, '/alice', 1400)
  await visit(90, '/alice?category=7', null)
  await visit(480, '/alice?view=books', 90)
  await visit(150, '/bob', null)
  await visit(270, '/recent', null)
  await visit(53, '/books', 53)
  await visit(85, '/category/7', null)
  await visit(401, '/books', 85)
})

test('手册和文档路径使用用户名区分同名手册', () => {
  assert.equal(bookURL('user-1', 'python'), '/user-1/python')
  assert.equal(bookURL('/other', 'help?'), '/%2Fother/help%3F')
  assert.equal(documentURL('user-2', 'python', 5), '/user-2/python/5')
  assert.equal(documentURL('user-2', 'python', '入门'), '/user-2/python/' + encodeURIComponent('入门'))
})

test('个人目录切换分类时保留搜索词和主页地址', () => {
  assert.equal(profileBooksURL('member-2'), '/member-2?view=books')
  assert.equal(profileBooksURL('member-2', 7), '/member-2?category=7')
  for (const category of [undefined, 7]) {
    const url = new URL(profileBooksURL('member-2', category, 'C++ & #1'), 'https://wiki.test')
    assert.equal(url.searchParams.get('q'), 'C++ & #1')
    assert.equal(url.searchParams.has('category'), !!category)
    assert.equal(url.searchParams.has('view'), !category)
  }
})
