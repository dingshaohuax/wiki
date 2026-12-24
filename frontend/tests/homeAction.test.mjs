import assert from 'node:assert/strict'
import test from 'node:test'
import { previewOwnProfile, readAccountAvatar, readHomeAction, rememberHomeAction, syncHomeAction } from '../src/api/homeAction.ts'

function mockStorage(t) {
  const values = new Map()
  const writes = t.mock.fn((key, value) => values.set(key, value))
  globalThis.window = { localStorage: { getItem: key => values.get(key), setItem: writes, removeItem: key => values.delete(key) } }
  t.after(() => { delete globalThis.window })
  return { values, writes }
}

test('首页缓存入口状态，会话失效或关闭登录后按真实响应更新', t => {
  const { values, writes } = mockStorage(t)
  assert.equal(readHomeAction(), 'guest')
  rememberHomeAction('member')
  syncHomeAction({ userId: 5, username: 'alice', admin: true, loginEnabled: true })
  assert.equal(previewOwnProfile('alice'), true)
  syncHomeAction({ userId: 7, username: 'bob', admin: false, loginEnabled: true })
  assert.equal(previewOwnProfile('alice'), false)
  assert.equal(previewOwnProfile('bob'), true)
  assert.deepEqual([...values], [['wiki:home-action', 'member'], ['wiki:account-username', 'bob']])
  assert.equal(writes.mock.callCount(), 3)
  assert.equal(readHomeAction(), 'member')

  syncHomeAction({ userId: 0, loginEnabled: true })
  assert.equal(previewOwnProfile('bob'), false)
  assert.equal(readHomeAction(), 'guest')
  syncHomeAction({ userId: 0, loginEnabled: false })
  assert.equal(readHomeAction(), 'hidden')
  values.set('wiki:home-action', 'invalid')
  assert.equal(readHomeAction(), 'guest')
})

test('只缓存头像地址、公开用户名和入口状态，信息不变时不重复写入', t => {
  const { values, writes } = mockStorage(t)
  const member = { userId: 5, username: 'alice', admin: true, avatar: '/api/assets/profile-avatar/5/avatar.webp' }
  syncHomeAction(member)
  assert.equal(readAccountAvatar(), member.avatar)
  assert.equal(values.size, 3)
  syncHomeAction(member)
  assert.equal(writes.mock.callCount(), 3)
  const avatar = 'https://example.com/photo.png'
  syncHomeAction({ ...member, avatar })
  assert.equal(readAccountAvatar(), avatar)
  assert.equal(writes.mock.callCount(), 4)
  syncHomeAction({ ...member, avatar: '' })
  assert.equal(readAccountAvatar(), undefined)
  assert.equal(values.has('wiki:account-avatar'), false)
})

test('重新登录、退出、会话失效或新账号没有头像时清除旧头像', t => {
  const { values } = mockStorage(t)
  for (const update of [
    () => rememberHomeAction('member'),
    () => rememberHomeAction('guest'),
    () => syncHomeAction({ userId: 0, loginEnabled: true }),
    () => syncHomeAction({ userId: 0, loginEnabled: false }),
    () => syncHomeAction({ userId: 7 }),
  ]) {
    syncHomeAction({ userId: 5, username: 'alice', avatar: 'https://example.com/alice.jpg' })
    update()
    assert.equal(values.has('wiki:account-avatar'), false)
    assert.equal(values.has('wiki:account-username'), false)
  }
  values.set('wiki:account-avatar', '/api/session')
  assert.equal(readAccountAvatar(), undefined)
})

test('静态首屏或禁用本地存储时默认显示立即使用', t => {
  assert.equal(readHomeAction(), 'guest')
  assert.equal(readAccountAvatar(), undefined)
  globalThis.window = { get localStorage() { throw new Error('disabled') } }
  t.after(() => { delete globalThis.window })
  assert.equal(readHomeAction(), 'guest')
  assert.equal(readAccountAvatar(), undefined)
  assert.doesNotThrow(() => rememberHomeAction('member'))
  assert.equal(previewOwnProfile('alice'), false)
})
