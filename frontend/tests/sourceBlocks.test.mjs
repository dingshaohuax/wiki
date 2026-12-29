import assert from 'node:assert/strict'
import test from 'node:test'
import { history, redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { sameSource, sourceDocument } from '../src/components/source/sourceBlocks.ts'

const first = 'bda236ea-d769-4ca1-9532-ccd63e289b21'
const last = '53bba41d-890b-4259-979c-80124b6054cb'
const marker = id => ':::wiki-block{' + id + '}'
const markdown = ['前言', marker(first), '中间', marker(last), '结尾'].join('\n')
const blocks = [{ id: first, content: '私密' }, { id: last, content: '' }]

function editor(data, readOnly = false) {
  const { doc, extensions, read } = sourceDocument(data)
  let state = EditorState.create({ doc, extensions: [extensions, history(), EditorState.readOnly.of(readOnly)] })
  return {
    get state() { return state },
    dispatch: transaction => { state = transaction.state },
    update(changes) { state = state.update({ changes }).state },
    read: () => read(state),
  }
}

test('源码中同时编辑正文和多个块，普通正文只回传占位符', () => {
  const source = editor({ markdown, blocks })
  const { doc } = source.state
  assert.equal(doc.toString(), ['前言', marker(first), '私密', ':::', '中间', marker(last), '', ':::', '结尾'].join('\n'))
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

test('保护 ID、分隔线和边界换行，拒绝跨块删除、整块粘贴与跨边界批量替换', () => {
  const source = editor({ markdown, blocks })
  const { doc } = source.state
  for (const n of [2, 4, 6, 8]) {
    const { from, to } = doc.line(n)
    for (const edit of [
      { from: from + 1, to, insert: '覆盖' },
      { from: from - 1, to: from },
      { from: to, to: to + 1 },
      { from, insert: '新' },
      { from: to, insert: '新' },
      { from: 0, to: doc.length },
      [{ from: 0, insert: '新' }, { from: to - 1, to }],
      { from: doc.length, insert: doc },
    ]) {
      source.update(edit)
      assert.ok(source.state.doc.eq(doc))
    }
  }
  assert.deepEqual(source.read(), { markdown, blocks })
  source.update({ from: doc.line(3).from, to: doc.line(3).to })
  assert.deepEqual(source.read(), { markdown, blocks: [{ id: first, content: '' }, blocks[1]] })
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
