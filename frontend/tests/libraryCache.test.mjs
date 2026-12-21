import assert from 'node:assert/strict'
import test from 'node:test'
import { libraryRevision, request } from '../src/api/wiki.ts'
import { cachedLibrary, forgetLibrary, isFresh, loadRecent, rememberLibrary } from '../src/pages/libraryCache.ts'

test('全站和作者目录按会话隔离，目录和分页可独立更新，最多保留三份', () => {
  const session = { userId: 1 }
  const catalog = { view: 'full' }
  const recent = { query: 'code' }
  rememberLibrary(session, '', { catalog })
  rememberLibrary(session, 'alice', { recent })
  rememberLibrary(session, 'alice', { catalog })
  assert.deepEqual(cachedLibrary(session, ''), { catalog })
  assert.deepEqual(cachedLibrary(session, 'alice'), { catalog, recent })
  assert.equal(cachedLibrary({ userId: 1 }, 'alice'), undefined)
  rememberLibrary(session, 'bob', { catalog })
  rememberLibrary(session, 'carol', { catalog })
  assert.equal(cachedLibrary(session, ''), undefined)
  forgetLibrary(session, 'alice')
  assert.equal(cachedLibrary(session, 'alice'), undefined)
  assert.deepEqual(cachedLibrary(session, 'bob'), { catalog })
})

test('一分钟内复用列表，读取和写入失败不影响缓存，成功编辑或删除后重新核对', async t => {
  const saved = { loadedAt: Date.now(), revision: libraryRevision }
  assert.equal(isFresh(saved), true)
  assert.equal(isFresh({ ...saved, loadedAt: saved.loadedAt - 60_000 }), false)
  t.mock.method(globalThis, 'fetch', async (_, { method }) => method === 'POST'
    ? Response.json({ detail: '创建失败' }, { status: 409 })
    : new Response(null, { status: 204 }))
  await request('/api/documents/8')
  await assert.rejects(request('/api/documents', 'POST'), /创建失败/)
  assert.equal(isFresh(saved), true)
  await request('/api/documents/8', 'PUT')
  assert.equal(isFresh(saved), false)
  const updated = { ...saved, revision: libraryRevision }
  await request('/api/books/1?expectedDocumentCount=2', 'DELETE')
  assert.equal(isFresh(updated), false)
})

test('翻页保留原列表，返回刷新沿新游标读取已加载的页数，服务端页数减少时提前结束', async t => {
  const pages = [
    ['', [4, 3], 'old'], ['old', [2, 1], ''],
    ['', [5, 4], 'new'], ['new', [3, 2], 'more'],
    ['', [5], ''],
  ]
  const signal = new AbortController().signal
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const [cursor, ids, nextCursor] = pages.shift()
    const params = new URL(url, 'https://wiki.test').searchParams
    assert.equal(params.get('username'), 'author')
    assert.equal(params.get('q'), 'c++')
    assert.equal(params.get('cursor') ?? '', cursor)
    assert.equal(init.signal, signal)
    return Response.json({ documents: ids.map(id => ({ id })), nextCursor })
  })
  const first = await loadRecent('author', 'c++', signal)
  const second = await loadRecent('author', 'c++', signal, first, true)
  const refreshed = await loadRecent('author', 'c++', signal, second)
  const shorter = await loadRecent('author', 'c++', signal, refreshed)
  const ids = list => list.documents.map(doc => doc.id)
  assert.deepEqual(ids(first), [4, 3])
  assert.deepEqual(ids(second), [4, 3, 2, 1])
  assert.deepEqual(ids(refreshed), [5, 4, 3, 2])
  assert.equal(refreshed.nextCursor, 'more')
  assert.deepEqual(ids(shorter), [5])
  assert.equal(shorter.pages, 1)
  assert.equal(pages.length, 0)
})
