import assert from 'node:assert/strict'
import test from 'node:test'
import { blockPayload, blockReference, secretContainers } from '../src/api/blocks.ts'
import { richDraft, richSnapshot } from '../src/components/richBlocks.ts'

const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'
const container = (id, text) => `:::secret{id="${id}"}\n${text}\n:::`

function editor(value) {
  const view = {
    value,
    getMarkdown: () => view.value,
    state: { doc: { forEach: callback => secretContainers(view.value).forEach(({ attrs }) =>
      callback({ type: { name: 'customContainer' }, attrs: { kind: 'secret', attributes: attrs } })) } },
  }
  return view
}

test('主文和块共用原生 Markdown，编辑与撤销只改动对应部分，提交时再拆分', () => {
  const first = container(a, '内部 A  ')
  const second = container(b, '内部 B\r\n第二行')
  const raw = ['开头', first, second].join('\r\n\r\n')
  const rendered = ['开头', container(a, '内部 A'), container(b, '内部 B\n第二行')].join('\n\n')
  const view = editor(rendered)
  const snapshot = richSnapshot(view, raw)
  view.value = rendered.replace('内部 A', '内部 A 修改')
  const draft = richDraft(view, snapshot)
  assert.deepEqual(draft.ids, [a, b])
  assert.equal(draft.content, raw.replace(first, container(a, '内部 A 修改')))
  const saved = blockPayload({ content: draft.content, blocks: draft.ids.map(id => ({ id, permission: 'hidden' })) })
  assert.equal(saved.content, ['开头', blockReference(a), blockReference(b)].join('\r\n\r\n'))
  assert.equal(saved.blocks[1].content, '内部 B\r\n第二行')
  view.value = rendered
  assert.equal(richDraft(view, snapshot).content, raw)
  view.value = rendered.replace('开头', '开头补充')
  assert.equal(richDraft(view, snapshot).content, raw.replace('开头', '开头补充'))
  view.value = '开头补充'
  assert.deepEqual(richDraft(view, snapshot), { content: '开头补充', ids: [] })
})

test('转存与撤销按主文和各块分别恢复原始 Markdown', () => {
  const rendered = '文档\n\n' + container(a, '原链接')
  const raw = rendered.replace('原链接', '原链接  ')
  const view = editor(rendered)
  const original = richSnapshot(view, raw)
  view.value = rendered.replace('原', '新')
  original.converted = richSnapshot(view, raw.replace('原', '新'))
  view.value = view.value.replace('文档', '文档改')
  assert.equal(richDraft(view, original).content, raw.replace('原', '新').replace('文档', '文档改'))
  view.value = rendered
  assert.equal(richDraft(view, original).content, raw)
})
