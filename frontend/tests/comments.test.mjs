import assert from 'node:assert/strict'
import test from 'node:test'
import { commentConfig, commentDraftKey } from '../src/api/wiki.ts'

const server = 'https://comments.example.com'
const site = 'Wiki Comments'

test('未取得完整的评论配置时不启用评论', () => {
  assert.equal(commentConfig(), undefined)
  assert.equal(commentConfig({ artalkServer: server }), undefined)
  assert.equal(commentConfig({ artalkSite: site }), undefined)
})

test('评论使用会话下发的站点名和管理权限', () => {
  const session = { artalkServer: server, artalkSite: '技术笔记 Comments' }
  for (const canManage of [false, true]) {
    assert.deepEqual(commentConfig({ ...session, commentAdmin: canManage }), {
      server, site: session.artalkSite, canManage,
    })
  }
})

test('评论草稿按服务、站点和页面隔离', () => {
  const key = commentDraftKey(server, site, '/doc/1')
  assert.equal(key, commentDraftKey(server, site, '/doc/1'))
  assert.notEqual(key, commentDraftKey('https://other.example.com', site, '/doc/1'))
  assert.notEqual(key, commentDraftKey(server, 'Wiki', '/doc/1'))
  assert.notEqual(key, commentDraftKey(server, site, '/guestbook'))
})
