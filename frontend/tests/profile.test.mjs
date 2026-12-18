import assert from 'node:assert/strict'
import test from 'node:test'
import { profileBooksURL } from '../src/api/wiki.ts'
import { bookURL, documentURL } from '../src/api/paths.ts'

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
