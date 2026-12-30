import assert from 'node:assert/strict'
import test from 'node:test'
import { blockReference, visualBlockMarkdown } from '../src/api/blocks.ts'
import { richDraft, richSnapshot } from '../src/components/richBlocks.ts'

const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'
const paragraph = text => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const secret = (id, text) => ({
  type: 'customContainer', attrs: { kind: 'secret', attributes: { id } }, content: [paragraph(text)],
})

// 记录传给 Markdown 序列化器的每篇文档。主文档必须在序列化之前移除全部私密正文。
function editor(...nodes) {
  const serialized = []
  return {
    nodes, serialized,
    state: { doc: { toJSON: () => ({ type: 'doc', content: nodes }) } },
    markdown: {
      serialize(doc) {
        serialized.push(doc)
        return doc.content.map(node => node.content[0].text).join('\n\n')
      },
    },
  }
}

test('主文和各块按节点独立序列化，块内编辑和撤销不改变原文格式或携带权限', () => {
  const main = ['开头', blockReference(a), blockReference(b)].join('\r\n')
  const blocks = [{ id: b, content: '内部 B\r\n第二行' }, { id: a, content: '内部 A  ' }]
  const view = editor(paragraph('开头'), secret(a, '内部 A'), secret(b, '内部 B\n第二行'))
  const snapshot = richSnapshot(view, { content: main, blocks: blocks.map(block => ({ ...block, password: '不可序列化' })) })
  view.nodes[1] = secret(a, '~~~\n:::\n内部 A 修改')
  assert.deepEqual(richDraft(view, snapshot), {
    content: main, sourceBlocks: [{ id: a, content: '~~~\n:::\n内部 A 修改' }, blocks[0]],
  })
  assert.ok(!JSON.stringify(view.serialized.at(-1)).includes('内部'))
  assert.ok(!JSON.stringify(view.serialized).includes('不可序列化'))
  view.nodes[1] = secret(a, '内部 A')
  view.nodes[0] = paragraph('开头补充')
  assert.deepEqual(richDraft(view, snapshot), {
    content: ['开头补充', blockReference(a), blockReference(b)].join('\r\n\r\n'),
    sourceBlocks: [blocks[1], blocks[0]],
  })
  view.nodes.splice(1)
  assert.deepEqual(richDraft(view, snapshot), { content: '开头补充', sourceBlocks: [] })
})

test('被代码围栏遮住的引用不展开正文，编辑其他段落时保留原块，新输入的单行示例不绑定权限', () => {
  const main = ['~~~md', blockReference(a), '~~~'].join('\n')
  const blocks = [{ id: a, content: '未展开的私密正文' }]
  const visual = visualBlockMarkdown(main, blocks)
  assert.ok(visual.includes(blockReference(a)))
  assert.ok(!visual.includes(blocks[0].content))
  const view = editor(paragraph(visual))
  const snapshot = richSnapshot(view, { content: main, blocks })
  view.nodes.push(paragraph(blockReference(b)))
  assert.deepEqual(richDraft(view, snapshot), { content: visual + '\n\n\\' + blockReference(b), sourceBlocks: blocks })
})

test('转存与撤销按主文和各块分别恢复原始 Markdown', () => {
  const view = editor(paragraph('文档'), secret(a, '原链接'))
  const original = richSnapshot(view, { content: '文档\n' + blockReference(a), blocks: [{ id: a, content: '原链接  ' }] })
  view.nodes[1] = secret(a, '新链接')
  original.converted = richSnapshot(view, { content: '文档\n' + blockReference(a), blocks: [{ id: a, content: '新链接  ' }] })
  view.nodes[0] = paragraph('文档改')
  assert.equal(richDraft(view, original).sourceBlocks[0].content, '新链接  ')
  view.nodes[1] = secret(a, '原链接')
  assert.equal(richDraft(view, original).sourceBlocks[0].content, '原链接  ')
})
