import assert from 'node:assert/strict'
import test from 'node:test'
import { commentConfig, commentDraftKey } from '../src/api/wiki.ts'
import { bookURL, guestbookURL } from '../src/api/paths.ts'

const server = 'https://comments.example.com'
const site = 'Wiki'

test('访客在全站和不同作者留言板的地址、草稿各自独立', () => {
  const pages = [guestbookURL(''), guestbookURL('owner'), guestbookURL('member-2')]
  assert.deepEqual(pages, ['/guestbook', '/guestbook/owner', '/guestbook/member-2'])
  assert.notEqual(guestbookURL('owner'), bookURL('owner', 'guestbook'))
  const keys = [guestbookURL(), guestbookURL(1), guestbookURL(2)]
  assert.deepEqual(keys, ['/guestbook', '/guestbook/1', '/guestbook/2'])
  assert.equal(new Set(keys.map(key => commentDraftKey(server, site, key, 0))).size, 3)
})

test('未取得完整的评论配置时不启用评论', () => {
  assert.equal(commentConfig(), undefined)
  assert.equal(commentConfig({ artalkServer: server }), undefined)
  assert.equal(commentConfig({ artalkSite: site }), undefined)
})

test('评论使用会话下发的站点名和管理权限', () => {
  const session = { artalkServer: server, artalkSite: '技术笔记 Comments', userId: 1, admin: true }
  for (const canManage of [false, true]) {
    assert.deepEqual(commentConfig({ ...session, commentAdmin: canManage }), {
      server, site: session.artalkSite, userId: 1, canManage,
    })
  }
  assert.equal(commentConfig({ ...session, admin: false, commentAdmin: true }).canManage, false)
})

test('评论草稿按服务、站点、页面和登录用户隔离', () => {
  const key = commentDraftKey(server, site, '/doc/1', 1)
  assert.equal(key, commentDraftKey(server, site, '/doc/1', 1))
  assert.notEqual(key, commentDraftKey('https://other.example.com', site, '/doc/1', 1))
  assert.notEqual(key, commentDraftKey(server, 'Team Notes', '/doc/1', 1))
  assert.notEqual(key, commentDraftKey(server, site, '/guestbook', 1))
  assert.notEqual(key, commentDraftKey(server, site, '/doc/1', 2))
  assert.notEqual(key, commentDraftKey(server, site, '/doc/1', 0))
})
