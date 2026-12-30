import assert from 'node:assert/strict'
import test from 'node:test'
import { history, redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { blockIds, isBlockId, syncBlockRefs } from '../src/api/blocks.ts'
import { sameSource, sourceDocument } from '../src/components/source/sourceBlocks.ts'

const first = 'bda236ea-d769-4ca1-9532-ccd63e289b21'
const last = '53bba41d-890b-4259-979c-80124b6054cb'
const marker = id => ':::secret{' + id + '}'
const header = id => ':::secret{id="' + id + '"}'
const markdown = ['前言', marker(first), '中间', marker(last), '结尾'].join('\n')
const blocks = [{ id: first, content: '私密' }, { id: last, content: '' }]

function editor(data, readOnly = false) {
  const { doc, extensions, read } = sourceDocument(data)
  let state = EditorState.create({ doc, extensions: [extensions, history(), EditorState.readOnly.of(readOnly)] })
  return {
    get state() { return state },
    dispatch: transaction => { state = transaction.state },
    update(changes, userEvent) { state = state.update({ changes, userEvent }).state },
    read: () => read(state),
  }
}

test('源码中同时编辑正文和多个块，普通正文只回传占位符', () => {
  const source = editor({ markdown, blocks })
  const { doc } = source.state
  assert.equal(doc.toString(), ['前言', header(first), '私密', ':::', '中间', header(last), '', ':::', '结尾'].join('\n'))
  source.update([
    { from: 0, insert: '# 标题\n' },
    { from: doc.line(3).from, insert: '🍓\n' },
    { from: doc.line(3).to, insert: '\n:::新内容' },
    { from: doc.line(7).from, insert: '\n:::操作\n:::\n' },
    { from: doc.length, insert: '。' },
  ])
  const changed = {
    markdown: '# 标题\n' + markdown + '。',
    blocks: [{ id: first, content: '🍓\n私密\n:::新内容' }, { id: last, content: '\n:::操作\n:::\n' }],
  }
  assert.deepEqual(source.read(), changed)
  assert.equal(undo(source), true)
  assert.deepEqual(source.read(), { markdown, blocks })
  assert.equal(redo(source), true)
  assert.deepEqual(source.read(), changed)
})

test('删除整块、跨块替换和清空文档都能撤销、重做', () => {
  const source = editor({ markdown, blocks })
  const { doc } = source.state
  source.update({ from: doc.line(2).from, to: doc.line(5).from })
  assert.deepEqual(source.read(), { markdown: ['前言', '中间', marker(last), '结尾'].join('\n'), blocks: [blocks[1]] })
  assert.ok(undo(source))
  assert.deepEqual(source.read(), { markdown, blocks })
  source.update({ from: doc.line(2).from, to: doc.line(8).to, insert: '替换' })
  assert.deepEqual(source.read(), { markdown: '前言\n替换\n结尾' })
  source.update({ from: 0, to: source.state.doc.length })
  assert.deepEqual(source.read(), { markdown: '' })
  assert.ok(undo(source))
  assert.ok(redo(source))
  assert.deepEqual(source.read(), { markdown: '' })
})

test('删除开始行或破坏结束行后，留在块外的内容作为普通正文，下一块仍可用', () => {
  const source = editor({ markdown, blocks })
  const { doc } = source.state
  source.update({ from: doc.line(2).from, to: doc.line(3).from })
  assert.deepEqual(source.read(), { markdown: ['前言', '私密', ':::', '中间', marker(last), '结尾'].join('\n'), blocks: [blocks[1]] })
  undo(source)
  source.update([
    { from: doc.line(2).from, insert: ':' },
    { from: doc.line(4).from, to: doc.line(4).to, insert: '普通文字' },
  ])
  assert.deepEqual(blockIds(source.read().markdown), [last])
  assert.equal(source.read().markdown, ['前言', ':' + header(first), '私密', '普通文字', '中间', marker(last), '结尾'].join('\n'))
  assert.deepEqual(source.read().blocks, [blocks[1]])
  undo(source)
  assert.deepEqual(source.read(), { markdown, blocks })
  source.update([{ from: doc.line(2).from, to: doc.line(3).from }, { from: doc.line(4).from, to: doc.line(5).from }])
  assert.deepEqual(source.read(), { markdown: ['前言', '私密', '中间', marker(last), '结尾'].join('\n'), blocks: [blocks[1]] })
})

test('剪切整块再粘贴到末尾保留正文和授权，复制出独立的私密块', () => {
  const source = editor({ markdown, blocks })
  const removed = new Map()
  const authorized = { ...blocks[0], permission: 'users', users: [{ id: 9 }] }
  const { doc } = source.state
  const from = doc.line(2).from
  const text = doc.sliceString(from, doc.line(4).to)
  source.update({ from, to: doc.line(5).from }, 'delete.cut')
  const afterCut = syncBlockRefs([authorized, { ...blocks[1], permission: 'hidden' }], removed, source.read().blocks)
  assert.deepEqual(afterCut.map(b => b.id), [last])
  source.update({ from: source.state.doc.length, insert: '\n' + text }, 'input.paste')
  assert.deepEqual(source.read().blocks, [blocks[1], blocks[0]])
  const moved = syncBlockRefs(afterCut, removed, source.read().blocks)
  assert.deepEqual(moved[1], authorized)
  source.update({ from: 0, insert: text + '\n' }, 'input.paste')
  const copied = syncBlockRefs(moved, removed, source.read().blocks)
  assert.equal(copied.length, 3)
  assert.notEqual(copied[0].id, first)
  assert.equal(source.state.doc.line(1).text, header(copied[0].id))
  assert.equal(copied[0].permission, 'hidden')
  assert.equal(copied[0].content, '私密')
  assert.deepEqual(copied[2], authorized)
  source.update({ from: source.state.doc.line(2).to, insert: '副本' })
  assert.deepEqual(source.read().blocks[0], { id: copied[0].id, content: '私密副本' })
  assert.deepEqual(blockIds(source.read().markdown), [copied[0].id, last, first])
})

test('普通文档可以粘贴外部加密块，新块与原文档 ID 隔离，编辑后仍保留', () => {
  const source = editor({ markdown: '' })
  source.update({ from: 0, insert: [header(first), '粘贴', ':::'].join('\n') }, 'input.paste')
  const { id } = source.read().blocks[0]
  assert.notEqual(id, first)
  assert.ok(undo(source))
  assert.equal(source.read().markdown, '')
  assert.ok(redo(source))
  assert.equal(source.read().blocks[0].id, id)
  source.update({ from: source.state.doc.line(2).to, insert: '的文字' })
  const { markdown, blocks } = source.read()
  assert.equal(markdown, marker(id))
  assert.deepEqual(syncBlockRefs(undefined, new Map(), blocks), [{ id, content: '粘贴的文字', permission: 'hidden' }])
})

test('撤销整块删除时恢复最新正文，块内独立的 ::: 不会提前结束该块', () => {
  const source = editor({ markdown: marker(first), blocks: [blocks[0]] })
  const text = '\n:::tip\n提示\n:::\n尾段'
  source.update({ from: source.state.doc.line(2).to, insert: text }, 'input.paste')
  const before = source.read()
  assert.equal(before.blocks[0].content, '私密' + text)
  const copied = source.state.doc.toString()
  assert.equal(copied, ':' + header(first) + '\n私密' + text + '\n::::')
  source.dispatch(source.state.update({ selection: { anchor: 0, head: source.state.doc.length }, userEvent: 'select' }))
  source.update({ from: 0, to: source.state.doc.length }, 'delete.cut')
  assert.equal(source.read().markdown, '')
  assert.ok(undo(source))
  assert.deepEqual(source.read(), before)
  assert.ok(redo(source))
  source.update({ from: 0, insert: copied }, 'input.paste')
  assert.deepEqual(source.read(), before)
})

test('允许改写 UUID、跨行删除和重新补全分隔符', () => {
  const source = editor({ markdown: marker(first), blocks: [blocks[0]] })
  source.update({ from: 0, to: header(first).length, insert: ':::secret{#' + last + '}' })
  assert.deepEqual(source.read(), { markdown: marker(last), blocks: [{ id: last, content: '私密' }] })
  source.update({ from: source.state.doc.line(2).to, to: source.state.doc.length })
  assert.deepEqual(blockIds(source.read().markdown), [])
  source.update({ from: source.state.doc.length, insert: '\n:::' })
  assert.deepEqual(source.read(), { markdown: marker(last), blocks: [{ id: last, content: '私密' }] })
})

test('保留各段换行、标记前后空白，忽略接口中块的排序', () => {
  const article = { markdown: '  ' + marker(first) + '\t\r\n正文\n' + marker(last),
    blocks: [{ id: first, content: '示例\r\n:::\n尾行' }, blocks[1]] }
  const source = editor(article)
  assert.deepEqual(source.read(), article)
  assert.ok(sameSource(source.read(), { ...article, blocks: [...article.blocks].reverse() }))
  source.update({ from: source.state.doc.line(4).to, insert: '\n新行' })
  assert.equal(source.read().markdown, article.markdown)
  assert.equal(source.read().blocks[0].content, '示例\r\n:::\r\n尾行\r\n新行')
  assert.ok(!sameSource(source.read(), article))
  undo(source)
  assert.deepEqual(source.read(), article)
})

test('只读源码不允许编辑，普通文档不产生块数据', () => {
  const data = { markdown: '普通正文\r\n可见的内容' }
  const reader = editor(data, true)
  reader.update({ from: 0, insert: '改写' })
  assert.deepEqual(reader.read(), data)
  const author = editor(data)
  author.update({ from: 0, insert: '改写\n' })
  assert.deepEqual(author.read(), { markdown: '改写\r\n' + data.markdown })
})

test('仅有一个加密块时也可以在块前后追加普通正文', () => {
  const data = { markdown: marker(first), blocks: [blocks[0]] }
  const source = editor(data)
  source.update([{ from: 0, insert: '前言\n' }, { from: source.state.doc.length, insert: '\n结尾' }])
  assert.deepEqual(source.read(), { markdown: '前言\n' + data.markdown + '\n结尾', blocks: data.blocks })
  undo(source)
  assert.deepEqual(source.read(), data)
})

test('使用原生顶层 Markdown 语义，代码、引用、提示、转义和未闭合容器均为普通文字', () => {
  const sample = [header(first), '示例', ':::'].join('\n')
  for (const text of [
    '~~~md\n' + sample + '\n~~~',
    '> ' + sample.replaceAll('\n', '\n> '),
    '::::tip\n' + sample + '\n::::',
    '\\' + sample,
    '    ' + sample.replaceAll('\n', '\n    '),
    ':::' + sample,
    ':::secret{id=oops}\n示例\n:::',
    ':::secret\n未闭合',
  ]) {
    const source = editor({ markdown: '' })
    source.update({ from: 0, insert: text }, 'input.paste')
    assert.deepEqual(source.read(), { markdown: text })
  }
})

test('手写缺省和非法 ID 的容器分配稳定 ID，紧邻的空容器也会独立保存', () => {
  const source = editor({ markdown: '' })
  const insert = [':::secret', '私密', ':::', ':::secret{#invalid}', ':::', ':::secret{#' + first + '}', '末尾', ':::'].join('\n')
  source.update({ from: 0, insert })
  const before = source.read()
  const ids = blockIds(before.markdown)
  assert.ok(ids.every(isBlockId))
  assert.equal(new Set(ids).size, 3)
  assert.equal(ids[2], first)
  assert.deepEqual(before.blocks, ['私密', '', '末尾'].map((content, index) => ({ id: ids[index], content })))
  source.update({ from: source.state.doc.line(2).to, insert: '修改' }, 'input.paste')
  assert.equal(source.read().markdown, before.markdown)
  assert.ok(undo(source))
  assert.deepEqual(source.read(), before)
  assert.ok(undo(source))
  assert.deepEqual(source.read(), { markdown: '' })
  assert.ok(redo(source))
  assert.deepEqual(source.read(), before)
})

test('粘贴含围栏代码、提示和独立结束行的副本，剪切后仍保留新 ID', () => {
  const content = [':::tip', '提示', ':::', '::::', '~~~md', ':::::::', header(last), '~~~', '保密尾段'].join('\n')
  const data = { markdown: marker(first), blocks: [{ id: first, content }] }
  const source = editor(data)
  const raw = source.state.doc.toString()
  assert.equal(raw, '::' + header(first) + '\n' + content + '\n:::::')
  assert.deepEqual(source.read(), data)
  source.update({ from: 0, insert: raw + '\n' }, 'input.paste')
  const [copy, real] = source.read().blocks
  assert.notEqual(copy.id, first)
  assert.equal(copy.content, content)
  assert.deepEqual(real, data.blocks[0])
  assert.equal(source.read().markdown, marker(copy.id) + '\n' + marker(first))
  const copied = source.state.doc.sliceString(0, source.state.doc.length - raw.length - 1)
  source.update({ from: 0, to: copied.length + 1 }, 'delete.cut')
  assert.deepEqual(source.read(), data)
  source.update({ from: source.state.doc.length, insert: '\n' + copied }, 'input.paste')
  const moved = { markdown: marker(first) + '\n' + marker(copy.id), blocks: [real, copy] }
  assert.deepEqual(source.read(), moved)
  assert.ok(undo(source))
  assert.deepEqual(source.read(), data)
  assert.ok(redo(source))
  assert.deepEqual(source.read(), moved)
})

test('内部单行占位不能作为源码插入主文档或块正文', () => {
  const source = editor({ markdown: marker(first), blocks: [blocks[0]] })
  source.update([
    { from: 0, insert: marker(last) + '\n' },
    { from: source.state.doc.line(3).from, insert: marker(last) + '\n' },
  ], 'input.paste')
  assert.deepEqual(source.read(), {
    markdown: '\\' + marker(last) + '\n' + marker(first),
    blocks: [{ id: first, content: '私密\n\\' + marker(last) }],
  })
})

test('列表和引用后仍能载入原块，无法解析的历史上下文不会将私密正文还原为普通文字', () => {
  for (const prefix of ['- 清单', '> 引用', '~~~md']) {
    const data = { markdown: prefix + '\r\n' + marker(first), blocks: [blocks[0]] }
    const source = editor(data)
    if (prefix !== '~~~md') assert.ok(source.state.doc.toString().includes(header(first)))
    assert.deepEqual(source.read(), data)
    source.update({ from: 0, insert: '前言\n' })
    assert.deepEqual(source.read(), { ...data, markdown: '前言\r\n' + data.markdown })
  }
  const data = { markdown: marker(first), blocks: [{ id: first, content: '~~~md\n未闭合' }] }
  const source = editor(data)
  assert.deepEqual(source.read(), data)
  source.update({ from: source.state.doc.length, insert: '\n新段落' })
  assert.deepEqual(source.read(), { ...data, markdown: data.markdown + '\n新段落' })
})
