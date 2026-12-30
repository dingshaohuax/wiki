import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blockIds, blockPayload, blockReference, expandBlocks, isBlockId, loadBlocks, secretBlock, syncBlockRefs, visibleArticle, visualBlockMarkdown,
} from '../src/api/blocks.ts'
import { readExportArticles } from '../src/components/exportDocuments.ts'
import { articleForExport } from '../src/pages/documentTree.ts'

const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'
const c = '33333333-3333-4333-8333-333333333333'
const marker = id => ':::secret{' + id + '}'
const shell = id => ':::secret{id="' + id + '"}\n\n:::'
const content = ['开头', marker(a), '  ' + marker(b) + '\t', marker(c), '结尾'].join('\r\n')
const draft = {
  id: 8, version: 2, title: '测试', content, bookId: 4, visible: true, parentId: null,
  blocks: [
    { id: c, permission: 'users', users: [{ id: 5, username: 'reader' }], content: '指定用户' },
    { id: a, permission: 'hidden', content: '私人笔记' },
    { id: b, permission: 'password', content: '口令内容', password: 'temporary' },
  ],
}

test('复制跳过加密块，作者的源码和导出按正文顺序包含草稿，不携带密码、标记或授权名单', async () => {
  assert.deepEqual(blockIds(content), [a, b, c])
  assert.equal(expandBlocks(content), '开头\r\n\r\n\r\n\r\n结尾')
  const output = await visibleArticle(articleForExport(draft, draft, true))
  assert.equal(output.content, '开头\r\n私人笔记\r\n口令内容\r\n指定用户\r\n结尾')
  assert.equal(output.blocks, undefined)
  assert.equal(output.visible, false)
  assert.deepEqual(blockPayload(draft.blocks)[0].userIds, [5])
  assert.throws(() => blockPayload([{ id: b, permission: 'password' }]), /加载完整/)
})

test('新建和整块复制各有独立 ID，Wiki 存储只识别独占一行的小写 UUID 引用', () => {
  assert.equal(secretBlock.name, 'secret')
  assert.equal(secretBlock.content, 'markdown')
  const first = secretBlock.create()
  const copy = secretBlock.onDuplicate(first)
  assert.ok(isBlockId(first.id) && isBlockId(copy.id))
  assert.notEqual(first.id, copy.id)
  assert.equal(blockReference(a), marker(a))
  assert.deepEqual(blockIds('  ' + marker(a) + '\t'), [a])
  const examples = ['行内 ' + marker(b), marker(c) + ' 说明', ':::secret{说明}', marker(a.replace('1', 'A')), ':::other{' + a + '}']
  const note = examples.join('\n')
  assert.deepEqual(blockIds(note), [])
  assert.equal(expandBlocks(note, draft.blocks), note)
})

test('可视化加载时隔开紧跟列表、引用和相邻块的占位行，加载块数据时保留源码', async t => {
  const raw = ['- 列表', '\t' + marker(a), marker(b), '> 引用', marker(c), '正文'].join('\r\n')
  const visual = ['- 列表', shell(a), shell(b), '> 引用', shell(c), '正文'].join('\n\n')
  assert.equal(visualBlockMarkdown(raw, draft.blocks), visual)
  assert.equal(visualBlockMarkdown(visual), visual)
  assert.deepEqual(blockIds(visual), [])
  const guest = visualBlockMarkdown(raw, [{ id: b, permission: 'password' }])
  assert.ok(guest.includes(shell(b)))
  assert.ok(!guest.includes(a) && !guest.includes(c))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: draft.version, blocks: draft.blocks }))
  const article = await loadBlocks({ ...draft, content: raw, blocks: undefined })
  assert.equal(article.content, raw)
  assert.deepEqual(article.blocks, draft.blocks)
})

test('读者按最新权限查看源码和导出，跳过未授权和未解锁的块，版本变化须刷新', async t => {
  const article = articleForExport(draft, draft)
  const reply = { version: 2, blocks: [{ id: b, permission: 'password' }, { id: c, permission: 'users', content: '指定用户' }] }
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/documents/8/blocks')
    return Response.json(reply)
  })
  assert.equal((await visibleArticle(article)).content, '开头\r\n\r\n\r\n指定用户\r\n结尾')
  reply.blocks[0].content = '密码可见'
  assert.equal((await visibleArticle(article)).content, '开头\r\n\r\n密码可见\r\n指定用户\r\n结尾')
  reply.version++
  await assert.rejects(loadBlocks(article), { status: 409 })
})

test('整本导出展开其它章节的加密块，ZIP 重新导入时默认隐藏含块的章节', async t => {
  const book = { id: 4, username: 'owner', path: 'guide', visible: true }
  const first = { id: 7, bookId: 4, parentId: null, content: '普通章节', visible: true }
  const second = { ...draft, blocks: undefined }
  const chapters = [first, second]
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/documents/8') return Response.json(second)
    if (url === '/api/documents/8/blocks') return Response.json({ version: 2, blocks: draft.blocks })
    assert.equal(url, '/api/books/guide?username=owner')
    return Response.json({ book, documents: chapters })
  })
  const docs = await readExportArticles(first, { book, chapters }, () => {}, new AbortController().signal)
  assert.equal(docs[1].visible, false)
  assert.equal(docs[1].content, expandBlocks(content, draft.blocks))
  assert.equal(docs[0].visible, true)
})

test('两种模式的新块默认仅自己可见，删除最后一块提交空数组，撤销恢复内容和权限', () => {
  const removed = new Map()
  assert.equal(syncBlockRefs(undefined, removed), undefined)
  const empty = { id: b, content: '' }
  assert.deepEqual(syncBlockRefs(undefined, removed, [empty]), [{ ...empty, permission: 'hidden' }])
  const remaining = syncBlockRefs(draft.blocks, removed, [])
  assert.deepEqual(blockPayload(remaining), [])
  assert.deepEqual(syncBlockRefs(remaining, removed, [{ id: b, content: '口令内容' }]), [draft.blocks[2]])
})
