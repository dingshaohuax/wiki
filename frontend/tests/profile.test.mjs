import assert from 'node:assert/strict'
import test from 'node:test'
import { loginDestination, profileBooksURL } from '../src/api/wiki.ts'
import { bookURL, documentURL } from '../src/api/paths.ts'

test('登录后按会话进入本人主页，阅读中或会话不可用时刷新原页', async t => {
  const replies = [Response.json({ userId: 2, username: 'member-2' }), Response.json({ userId: 0 }), Response.error()]
  const fetch = t.mock.method(globalThis, 'fetch', async () => replies.shift())
  assert.equal(await loginDestination(true), undefined)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(await loginDestination(false), '/member-2')
  assert.equal(fetch.mock.calls[0].arguments[0], '/api/session')
  assert.equal(await loginDestination(false), undefined)
  assert.equal(await loginDestination(false), undefined)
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
