import assert from 'node:assert/strict'
import test from 'node:test'
import { history, redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { blockPayload, blockReference, isBlockId, secretContainers, syncBlockRefs } from '../src/api/blocks.ts'
import { sourceDocument } from '../src/components/source/sourceBlocks.ts'

const first = 'bda236ea-d769-4ca1-9532-ccd63e289b21'
const last = '53bba41d-890b-4259-979c-80124b6054cb'
const header = id => ':::secret{id="' + id + '"}'
const block = (id, content = '') => [header(id), content, ':::'].join('\n')
const markdown = ['前言', block(first, '私密'), '中间', block(last), '结尾'].join('\n')
const ids = [first, last]

function editor(markdown = '', readOnly = false) {
  const { doc, extensions, read } = sourceDocument(markdown)
  let state = EditorState.create({ doc, extensions: [extensions, history(), EditorState.readOnly.of(readOnly)] })
  return {
    get state() { return state },
    dispatch: transaction => { state = transaction.state },
    update(changes, userEvent) { state = state.update({ changes, userEvent }).state },
    read: () => read(state),
  }
}

test('直接展示完整源码，正文与多个块一同编辑，只有保存时才拆出占位符', () => {
  const source = editor(markdown)
  const { doc } = source.state
  assert.equal(doc.toString(), markdown)
  assert.deepEqual(source.read(), { markdown, ids })
  source.update([
    { from: 0, insert: '# 标题\n' },
    { from: doc.line(3).from, insert: '🍓\n' },
    { from: doc.line(3).to, insert: '\n:::新内容' },
    { from: doc.line(7).from, insert: '第二段' },
    { from: doc.length, insert: '。' },
  ])
  const changed = source.read()
  const content = '🍓\n私密\n:::新内容'
  assert.deepEqual(changed, {
    markdown: ['# 标题', '前言', block(first, content), '中间', block(last, '第二段'), '结尾。'].join('\n'), ids,
  })
  const blocks = syncBlockRefs(undefined, new Map(), changed.ids)
  const payload = blockPayload({ content: changed.markdown, blocks })
  assert.equal(payload.content, ['# 标题', '前言', blockReference(first), '中间', blockReference(last), '结尾。'].join('\n'))
  assert.deepEqual(payload.blocks.map(b => b.content), [content, '第二段'])
  assert.ok(undo(source))
  assert.deepEqual(source.read(), { markdown, ids })
  assert.ok(redo(source))
  assert.deepEqual(source.read(), changed)
})

test('删除整块、跨块替换和清空文档都能撤销、重做', () => {
  const source = editor(markdown)
  const { doc } = source.state
  source.update({ from: doc.line(2).from, to: doc.line(5).from })
  assert.deepEqual(source.read(), { markdown: ['前言', '中间', block(last), '结尾'].join('\n'), ids: [last] })
  assert.ok(undo(source))
  assert.deepEqual(source.read(), { markdown, ids })
  source.update({ from: doc.line(2).from, to: doc.line(8).to, insert: '替换' })
  assert.deepEqual(source.read(), { markdown: '前言\n替换\n结尾', ids: [] })
  source.update({ from: 0, to: source.state.doc.length })
  assert.deepEqual(source.read(), { markdown: '', ids: [] })
  assert.ok(undo(source))
  assert.ok(redo(source))
  assert.deepEqual(source.read(), { markdown: '', ids: [] })
})

test('作者可以直接删除或改写围栏，未配对的内容作为普通 Markdown', () => {
  const source = editor(markdown)
  const { doc } = source.state
  source.update({ from: doc.line(2).from, to: doc.line(3).from })
  assert.deepEqual(source.read(), { markdown: ['前言', '私密', ':::', '中间', block(last), '结尾'].join('\n'), ids: [last] })
  undo(source)
  source.update([
    { from: doc.line(2).from, insert: ':' },
    { from: doc.line(4).from, to: doc.line(4).to, insert: '普通文字' },
  ])
  assert.deepEqual(source.read(), {
    markdown: ['前言', ':' + header(first), '私密', '普通文字', '中间', block(last), '结尾'].join('\n'), ids: [last],
  })
  undo(source)
  assert.deepEqual(source.read(), { markdown, ids })
  source.update([{ from: doc.line(2).from, to: doc.line(3).from }, { from: doc.line(4).from, to: doc.line(5).from }])
  assert.deepEqual(source.read(), { markdown: ['前言', '私密', '中间', block(last), '结尾'].join('\n'), ids: [last] })
})

test('剪切移动整块保留权限，副本分配独立 ID 和默认权限', () => {
  const source = editor(markdown)
  const removed = new Map()
  const authorized = { id: first, permission: 'users', users: [{ id: 9 }] }
  const { doc } = source.state
  const from = doc.line(2).from
  const text = doc.sliceString(from, doc.line(4).to)
  source.update({ from, to: doc.line(5).from }, 'delete.cut')
  const afterCut = syncBlockRefs([authorized, { id: last, permission: 'hidden' }], removed, source.read().ids)
  assert.deepEqual(afterCut.map(b => b.id), [last])
  source.update({ from: source.state.doc.length, insert: '\n' + text }, 'input.paste')
  const moved = syncBlockRefs(afterCut, removed, source.read().ids)
  assert.deepEqual(source.read().ids, [last, first])
  assert.deepEqual(moved[1], authorized)
  source.update({ from: 0, insert: text + '\n' }, 'input.paste')
  const copied = syncBlockRefs(moved, removed, source.read().ids)
  const copy = copied[0].id
  assert.notEqual(copy, first)
  assert.deepEqual(copied[0], { id: copy, permission: 'hidden' })
  assert.deepEqual(copied[2], authorized)
  source.update({ from: source.state.doc.line(2).to, insert: '副本' })
  assert.deepEqual(source.read().ids, [copy, last, first])
  assert.ok(source.read().markdown.startsWith(block(copy, '私密副本')))
})

test('普通文档粘贴外部块后获得新 UUID，撤销重做和继续编辑保留它', () => {
  const source = editor()
  source.update({ from: 0, insert: block(first, '粘贴') }, 'input.paste')
  const [id] = source.read().ids
  assert.ok(isBlockId(id))
  assert.notEqual(id, first)
  assert.ok(undo(source))
  assert.deepEqual(source.read(), { markdown: '', ids: [] })
  assert.ok(redo(source))
  assert.deepEqual(source.read().ids, [id])
  source.update({ from: source.state.doc.line(2).to, insert: '的文字' })
  assert.deepEqual(source.read(), { markdown: block(id, '粘贴的文字'), ids: [id] })
})

test('在块内插入提示和独立 ::: 自动加宽围栏，代码中的冒号不截断正文', () => {
  const source = editor(block(first, '私密'))
  const insert = '\n:::tip\n提示\n:::\n~~~md\n:::::::\n' + header(last) + '\n~~~\n尾段'
  source.update({ from: source.state.doc.line(2).to, insert }, 'input.paste')
  const before = source.read()
  assert.deepEqual(before, { markdown: ':' + header(first) + '\n私密' + insert + '\n::::', ids: [first] })
  assert.equal(secretContainers(before.markdown)[0].content, '私密' + insert)
  source.dispatch(source.state.update({ selection: { anchor: 0, head: source.state.doc.length }, userEvent: 'select' }))
  source.update({ from: 0, to: source.state.doc.length }, 'delete.cut')
  assert.ok(undo(source))
  assert.deepEqual(source.read(), before)
  assert.ok(redo(source))
  source.update({ from: 0, insert: before.markdown }, 'input.paste')
  assert.deepEqual(source.read(), before)
})

test('允许改写 UUID、删除和补全结束行，保留手写的简写属性', () => {
  const source = editor(block(first, '私密'))
  const opening = ':::secret{#' + last + ' title="标题"}'
  const complete = { markdown: opening + '\n私密\n:::', ids: [last] }
  source.update({ from: 0, to: header(first).length, insert: opening })
  assert.deepEqual(source.read(), complete)
  source.update({ from: source.state.doc.line(2).to, to: source.state.doc.length })
  assert.deepEqual(source.read(), { markdown: opening + '\n私密', ids: [] })
  source.update({ from: source.state.doc.length, insert: '\n:::' })
  assert.deepEqual(source.read(), complete)
})

test('保留围栏缩进、尾空白、混合换行和空行，新增行沿用相邻换行符', () => {
  const text = '  :' + header(first) + '\t\r\n示例\r\n:::\n尾行\r\n :::: \n正文\r\n' + block(last)
  const source = editor(text)
  assert.deepEqual(source.read(), { markdown: text, ids })
  const { doc } = source.state
  source.update([
    { from: doc.line(1).from, insert: '开头\n' },
    { from: doc.line(4).to, insert: '\n新行' },
    { from: doc.line(6).from, to: doc.line(7).from },
    { from: doc.length, insert: '\n结尾' },
  ])
  const changed = '开头\r\n' + text.replace('尾行', '尾行\r\n新行').replace('正文\r\n', '') + '\n结尾'
  assert.deepEqual(source.read(), { markdown: changed, ids })
  assert.ok(undo(source))
  assert.deepEqual(source.read(), { markdown: text, ids })
  assert.ok(redo(source))
  assert.deepEqual(source.read(), { markdown: changed, ids })
})

test('只读源码保持普通正文原样，即使有看似容器的文字也不补 ID', () => {
  const text = '可见正文\r\n:::secret\n示例\n:::\n' + blockReference(first)
  const reader = editor(text, true)
  reader.update({ from: 0, insert: '改写' })
  assert.deepEqual(reader.read(), { markdown: text, ids: [] })
  const author = editor('普通正文\r\n下一行')
  author.update({ from: 0, insert: '改写\n' })
  assert.deepEqual(author.read(), { markdown: '改写\r\n普通正文\r\n下一行', ids: [] })
})

test('只识别顶层容器，代码、引用、提示、转义、裸引用和未闭合容器均为普通文字', () => {
  const sample = block(first, '示例')
  for (const text of [
    '~~~md\n' + sample + '\n~~~',
    '> ' + sample.replaceAll('\n', '\n> '),
    '::::tip\n' + sample + '\n::::',
    '\\' + sample,
    '    ' + sample.replaceAll('\n', '\n    '),
    ':::' + sample,
    ':::secret{id=oops}\n示例\n:::',
    ':::secret\n未闭合',
    blockReference(first),
  ]) {
    const source = editor()
    source.update({ from: 0, insert: text }, 'input.paste')
    assert.deepEqual(source.read(), { markdown: text, ids: [] })
  }
})

test('手写缺省、非法、重复 ID 时回传稳定的唯一 UUID，保留其他属性、正文和原编辑区输入', () => {
  const source = editor()
  const insert = [
    ':::secret', '私密', ':::', '::::secret{#invalid title="保留"}', '::::',
    ':::secret{#' + first + '}', '末尾', ':::', block(first, '副本'),
  ].join('\n')
  source.update({ from: 0, insert })
  const before = source.read()
  assert.equal(source.state.doc.toString(), insert)
  assert.ok(before.ids.every(isBlockId))
  assert.equal(new Set(before.ids).size, 4)
  assert.equal(before.ids[2], first)
  const parsed = secretContainers(before.markdown)
  assert.deepEqual(parsed.map(b => b.attrs.id), before.ids)
  assert.equal(parsed[1].attrs.title, '保留')
  assert.deepEqual(parsed.map(b => b.content), ['私密', '', '末尾', '副本'])
  source.update({ from: insert.indexOf('invalid') + 'invalid'.length, insert: '2' }, 'input.paste')
  assert.deepEqual(source.read(), before)
  assert.ok(undo(source))
  assert.deepEqual(source.read(), before)
  assert.ok(undo(source))
  assert.deepEqual(source.read(), { markdown: '', ids: [] })
  assert.ok(redo(source))
  assert.deepEqual(source.read(), before)
})

test('直接插入同 ID 容器时，后面的原块保留原 ID', () => {
  const source = editor(block(first, '原文'))
  source.update({ from: 0, insert: block(first, '副本') + '\n' })
  const result = source.read()
  assert.ok(isBlockId(result.ids[0]))
  assert.notEqual(result.ids[0], first)
  assert.deepEqual(result, { markdown: block(result.ids[0], '副本') + '\n' + block(first, '原文'), ids: [result.ids[0], first] })
})

test('内部单行标记在编辑时原样保留，保存时才转义', () => {
  const source = editor(block(first, '私密'))
  source.update([
    { from: 0, insert: blockReference(last) + '\n' },
    { from: source.state.doc.line(3).from, insert: blockReference(last) + '\n' },
  ], 'input.paste')
  const result = source.read()
  assert.deepEqual(result, { markdown: blockReference(last) + '\n' + block(first, '私密\n' + blockReference(last)), ids: [first] })
  const payload = blockPayload({ content: result.markdown, blocks: syncBlockRefs(undefined, new Map(), result.ids) })
  assert.equal(payload.content, '\\' + blockReference(last) + '\n' + blockReference(first))
  assert.equal(payload.blocks[0].content, '私密\n\\' + blockReference(last))
})
