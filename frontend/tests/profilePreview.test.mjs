import assert from 'node:assert/strict'
import test from 'node:test'
import { readProfilePreview, syncProfilePreview } from '../src/pages/profilePreview.ts'

const alice = {
  username: 'alice', nickname: '爱丽丝', bio: '第一行\n**第二行**',
  avatar: '/api/assets/profile-avatar/2-face.webp', banner: 'https://example.com/sea.jpg',
}

function storage(t) {
  let saved
  const setItem = t.mock.fn((_, value) => { saved = value })
  globalThis.localStorage = { getItem: () => saved, setItem, removeItem: () => { saved = undefined } }
  t.after(() => { delete globalThis.localStorage })
  return setItem
}

test('主页按作者缓存四项公开资料，接口未变不重复写入，清空字段后不保留旧值', t => {
  const write = storage(t)
  syncProfilePreview('alice', { ...alice, id: 2, admin: true, themeColor: 'blue' })
  assert.deepEqual(readProfilePreview('alice'), alice)
  assert.equal(readProfilePreview('bob'), undefined)
  syncProfilePreview('bob', { ...alice, username: 'bob', nickname: '鲍勃' })
  syncProfilePreview('alice', alice)
  assert.equal(write.mock.callCount(), 2)
  const updated = { ...alice, nickname: '新昵称', avatar: '', bio: '', banner: '' }
  syncProfilePreview('alice', updated)
  assert.deepEqual(readProfilePreview('alice'), updated)
  assert.equal(readProfilePreview('bob').nickname, '鲍勃')
})

test('内嵌资料优先于旧缓存，后续接口、改名和失效依次更新预览', t => {
  storage(t)
  syncProfilePreview('alice', alice)
  const embedded = { ...alice, nickname: '首屏' }
  let script = { textContent: JSON.stringify(embedded), remove: () => { script = null } }
  globalThis.document = { getElementById: id => id === 'profile-data' ? script : null }
  t.after(() => { delete globalThis.document })
  assert.deepEqual(readProfilePreview('alice'), embedded)
  assert.equal(readProfilePreview('bob'), undefined)
  syncProfilePreview('alice', { ...alice, nickname: '更新' })
  assert.equal(readProfilePreview('alice').nickname, '更新')
  syncProfilePreview('alice', { ...alice, username: 'newname' })
  assert.equal(readProfilePreview('alice'), undefined)
  assert.equal(readProfilePreview('newname').nickname, alice.nickname)
  syncProfilePreview('newname')
  assert.equal(readProfilePreview('newname'), undefined)
})

test('限制缓存数量，拒绝异常图片地址，禁用存储时不阻塞页面', t => {
  storage(t)
  for (const username of ['alice', 'bob', 'carol', 'doris']) syncProfilePreview(username, { ...alice, username })
  assert.equal(readProfilePreview('alice'), undefined)
  assert.ok(readProfilePreview('bob'))
  for (const value of ['bad JSON', '{}', JSON.stringify([{ ...alice, avatar: '/api/session' }]),
    JSON.stringify([{ ...alice, banner: 'javascript:alert(1)' }])]) {
    globalThis.localStorage.getItem = () => value
    assert.equal(readProfilePreview('alice'), undefined)
  }
  delete globalThis.localStorage
  assert.doesNotThrow(() => syncProfilePreview('alice', alice))
  assert.equal(readProfilePreview('alice'), undefined)
})
