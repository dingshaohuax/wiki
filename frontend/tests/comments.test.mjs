import assert from 'node:assert/strict'
import test from 'node:test'
import { commentConfig, commentDraftKey } from '../src/api/wiki.ts'

const server = 'https://comments.example.com'
const site = 'Wiki'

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
