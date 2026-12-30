import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blockPayload, blockReference, checkBlockContent, expandBlocks, isBlockId, refreshArticle, secretBlock, secretContainers,
  syncBlockRefs, visibleArticle, withoutBlocks,
} from '../src/api/blocks.ts'
import { readExportArticles } from '../src/components/exportDocuments.ts'
import { articleForExport } from '../src/pages/documentTree.ts'

const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'
const c = '33333333-3333-4333-8333-333333333333'
const container = (id, body) => `:::secret{id="${id}"}\r\n${body}\r\n:::`
const content = ['开头', container(a, '私人笔记'), container(b, '口令内容'), container(c, '指定用户'), '结尾'].join('\r\n')
const draft = {
  id: 8, version: 2, title: '测试', content, bookId: 4, visible: true, parentId: null,
  blocks: [
    { id: c, permission: 'users', users: [{ id: 5, username: 'reader' }] },
    { id: a, permission: 'hidden' },
    { id: b, permission: 'password', password: 'temporary' },
  ],
}

test('作者使用完整 Markdown 草稿，保存时按出现顺序拆分，复制跳过全部块，导出仅展开正文', async t => {
  t.mock.method(globalThis, 'fetch', assert.fail)
  const article = articleForExport(draft, draft)
  assert.equal(withoutBlocks(article), '开头\r\n\r\n\r\n\r\n结尾')
  const output = await visibleArticle(article, undefined, false)
  assert.equal(output.content, '开头\r\n私人笔记\r\n口令内容\r\n指定用户\r\n结尾')
  assert.equal(output.blocks, undefined)
  assert.equal(output.visible, false)
  const payload = JSON.parse(JSON.stringify(blockPayload(article)))
  assert.deepEqual(payload, {
    content: ['开头', blockReference(a), blockReference(b), blockReference(c), '结尾'].join('\r\n'),
    blocks: [
      { id: a, permission: 'hidden', content: '私人笔记' },
      { id: b, permission: 'password', password: 'temporary', content: '口令内容' },
      { id: c, permission: 'users', userIds: [5], content: '指定用户' },
    ],
  })
  assert.equal(article.content, content)
})

test('手写容器、加宽分隔符和混合换行可拆分，代码中的示例保持原样', () => {
  const example = '~~~md\n' + container(a, '示例') + '\n~~~'
  const body = '内容\n:::\n\r\n~~~js\r\n:::secret{#demo}\n~~~'
  const article = { content: example + '\n\n::::secret{#' + a + '}\r\n' + body + '\r\n::::', blocks: [draft.blocks[1]] }
  assert.equal(secretContainers(article.content).length, 1)
  assert.equal(withoutBlocks(article), example + '\n\n')
  assert.equal(blockPayload(article).content, example + '\n\n' + blockReference(a))
  assert.equal(blockPayload(article).blocks[0].content, body)
  assert.equal(expandBlocks(article), example + '\n\n' + body)
})

test('未解锁的空容器不提交，空正文可以保存，缺失或重复的容器不将私密正文写入主文', () => {
  const article = { content: container(b, ''), blocks: [{ id: b, permission: 'password', locked: true }] }
  assert.equal(expandBlocks(article), '')
  assert.throws(() => blockPayload(article), /未加载完整/)
  article.blocks[0].locked = false
  assert.equal(blockPayload(article).blocks[0].content, '')
  for (const text of [container(b, '示例') + '\n\n' + container(b, '私人笔记'), '~~~md\n' + container(b, '私人笔记')]) {
    const invalid = { ...article, content: text }
    assert.throws(() => blockPayload(invalid), /不一致/)
    assert.equal(withoutBlocks(invalid), '')
  }
})

test('读取时拒绝被未闭合代码围栏吞掉的容器，主动删除容器仍可保存', async t => {
  const invalid = { ...draft, content: '~~~md\n' + draft.content }
  t.mock.method(globalThis, 'fetch', async () => Response.json(invalid))
  checkBlockContent(draft)
  assert.throws(() => checkBlockContent(invalid), /未能完整加载/)
  await assert.rejects(refreshArticle(draft), /未能完整加载/)
  await assert.rejects(visibleArticle(invalid, undefined, false), /不一致/)
  assert.deepEqual(blockPayload({ content: '~~~md\n示例', blocks: [] }), { content: '~~~md\n示例', blocks: [] })
})

test('新建和整块复制各有独立 ID，普通 Markdown 只转义独占一行的内部引用', () => {
  assert.equal(secretBlock.name, 'secret')
  assert.equal(secretBlock.content, 'markdown')
  const first = secretBlock.create()
  const copy = secretBlock.onDuplicate(first)
  assert.ok(isBlockId(first.id) && isBlockId(copy.id))
  assert.notEqual(first.id, copy.id)
  const examples = ['行内 ' + blockReference(b), blockReference(c) + ' 说明', ':::secret{说明}', blockReference(a.replace('1', 'A'))]
  const note = examples.join('\n')
  assert.deepEqual(blockPayload({ content: note }), { content: note, blocks: undefined })
  assert.equal(blockPayload({ content: blockReference(a) }).content, '\\' + blockReference(a))
})

test('读者查看源码和导出重新读取完整文档，按最新权限展开正文，版本变化须刷新', async t => {
  const reply = { ...draft, content: '开头\r\n' + container(b, ''), blocks: [{ id: b, permission: 'password', locked: true }] }
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/documents/8')
    return Response.json(reply)
  })
  assert.equal((await visibleArticle(draft)).content, '开头\r\n')
  reply.content = '开头\r\n' + container(b, '解锁内容')
  delete reply.blocks[0].locked
  assert.equal((await visibleArticle(draft)).content, '开头\r\n解锁内容')
  reply.content = '开头'
  delete reply.blocks
  assert.equal((await visibleArticle(draft)).content, '开头')
  assert.equal((await visibleArticle(reply)).content, '开头')
  reply.version++
  await assert.rejects(refreshArticle(draft), { status: 409 })
  assert.equal(fetch.mock.callCount(), 5)
})

test('整本导出每个其他章节只请求一次，ZIP 重新导入时默认隐藏有块的章节', async t => {
  const book = { id: 4, username: 'owner', path: 'guide', visible: true }
  const first = { id: 7, bookId: 4, parentId: null, content: '普通章节', visible: true }
  const chapters = [first, draft]
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/documents/8') return Response.json(draft)
    assert.equal(url, '/api/books/guide?username=owner')
    return Response.json({ book, documents: chapters })
  })
  const docs = await readExportArticles(first, { book, chapters }, () => {}, new AbortController().signal)
  assert.equal(docs[1].visible, false)
  assert.equal(docs[1].content, expandBlocks(draft))
  assert.equal(fetch.mock.callCount(), 2)
})

test('新块仅自己可见，删除最后一块提交空数组，撤销恢复权限', () => {
  const removed = new Map()
  assert.equal(syncBlockRefs(undefined, removed, []), undefined)
  assert.deepEqual(syncBlockRefs(undefined, removed, [b]), [{ id: b, permission: 'hidden' }])
  const remaining = syncBlockRefs(draft.blocks, removed, [])
  assert.deepEqual(blockPayload({ content: '', blocks: remaining }), { content: '', blocks: [] })
  assert.deepEqual(syncBlockRefs(remaining, removed, [b]), [draft.blocks[2]])
})
