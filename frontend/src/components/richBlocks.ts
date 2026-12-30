import { serializeMarkdownBlock } from '@dingshaohuax/md-editor/markdown'
import { blockMarker, blockReference, escapeReferences, secretBlock, visualBlockMarkdown } from '../api/blocks.ts'
import type { Article, DocumentBlock } from '../api/wiki.ts'
import type { RichEditor } from '../pages/readerNavigation'
import { replaceAssetLink } from './documentLinks.ts'
import type { SourceBlock } from './source/sourceBlocks'

type Markdown = NonNullable<RichEditor['markdown']>
type DocumentJSON = ReturnType<Markdown['parse']>
type Body = Pick<DocumentBlock, 'id' | 'content'>

function parseBody(manager: Markdown, id: string, content: string) {
  // 用容器的解析上下文，块内的容器示例不会另建一个顶层加密块。
  const wrapped = serializeMarkdownBlock({ name: secretBlock.name, attrs: { id }, content })
  const first = manager.parse(wrapped).content?.[0]
  if (first?.type === 'customContainer') return first.content
  // 正文中未闭合的代码围栏可能吞掉外层结束行。
  return manager.parse(content).content
}

// 首次展示和读者解锁仅替换容器正文，不重建编辑器，也不计入撤销历史。
// 批量转存时则把主文及所有块作为一次可撤销的替换。
export function fillRichBlocks(editor: RichEditor, blocks?: Body[], markdown?: string) {
  if (markdown === undefined && !blocks?.length) return
  const manager = editor.markdown!
  const tr = editor.state.tr
  if (markdown !== undefined) {
    const doc = manager.parse(visualBlockMarkdown(markdown, blocks))
    tr.replaceWith(0, tr.doc.content.size, editor.schema.nodeFromJSON(doc).content)
  }
  const byId = new Map(blocks?.map(block => [block.id, block.content]))
  const doc = tr.doc
  const start = tr.steps.length
  doc.forEach((node, offset) => {
    if (node.type.name !== 'customContainer' || node.attrs.kind !== secretBlock.name) return
    const id = node.attrs.attributes.id
    if (!byId.has(id)) return
    const content = byId.get(id)
    const body = content && parseBody(manager, id, content)
    const fragment = editor.schema.nodeFromJSON({ type: 'doc', content: body || [{ type: 'paragraph' }] }).content
    if (fragment.eq(node.content)) return
    const pos = tr.mapping.slice(start).map(offset)
    tr.replaceWith(pos + 1, pos + node.nodeSize - 1, fragment)
  })
  if (!tr.docChanged) return
  if (markdown === undefined) tr.setMeta('addToHistory', false)
  editor.view.dispatch(tr.setMeta('preventUpdate', true))
}

// 在序列化主文之前替换容器。即使块内语法残缺，私密正文也不会混入主文。
function splitRichBlocks(manager: Markdown, doc: DocumentJSON) {
  const blocks: SourceBlock[] = []
  const content = doc.content?.map(node => {
    if (node.type !== 'customContainer' || node.attrs?.kind !== secretBlock.name) return node
    const id = node.attrs.attributes.id
    blocks.push({ id, content: manager.serialize({ type: 'doc', content: node.content }) })
    return { type: 'paragraph', content: [{ type: 'text', text: blockReference(id) }] }
  })
  return { markdown: manager.serialize({ ...doc, content }), blocks }
}

type Snapshot = { raw: string; rendered?: string }
export type RichSnapshot = { main: Snapshot; blocks: Map<string, Snapshot>; converted?: RichSnapshot }

export function richSnapshot(editor: RichEditor, article: { content: string; blocks?: Body[] }): RichSnapshot {
  const value = splitRichBlocks(editor.markdown!, editor.state.doc.toJSON())
  const rendered = new Map(value.blocks.map(block => [block.id, block.content]))
  return {
    main: { raw: article.content, rendered: value.markdown },
    blocks: new Map(article.blocks?.map(({ id, content }) => [id, { raw: content ?? '', rendered: rendered.get(id) }])),
  }
}

export function richDraft(editor: RichEditor, original: RichSnapshot, article?: Article, transaction?: RichEditor['state']['tr']) {
  const manager = editor.markdown!
  const value = splitRichBlocks(manager, editor.state.doc.toJSON())
  const step = transaction?.steps.length === 1 ? transaction.steps[0] : undefined
  const before = transaction && step && 'attr' in step && (step.attr === 'src' || step.attr === 'url')
    ? splitRichBlocks(manager, transaction.before.toJSON()) : undefined

  // 主文和每块独立保留未修改的原始 Markdown，包括撤销和重做整篇转存。
  function restore(text: string, initial?: Snapshot, converted?: Snapshot, id?: string) {
    if (converted?.rendered === text) return converted.raw
    if (initial?.rendered === text) return initial.raw
    if (before && article) {
      const prev = id ? before.blocks.find(block => block.id === id)?.content : before.markdown
      const raw = id ? article.blocks?.find(block => block.id === id)?.content : article.content
      if (prev && raw && prev !== raw && prev !== text) {
        const next = replaceAssetLink(raw, prev, text)
        if (next && manager.serialize(manager.parse(next)) === text) return next
      }
    }
    const newline = initial?.raw.match(/\r\n?|\n/)?.[0] ?? '\n'
    return text.replace(/\r\n?|\n/g, newline)
  }
  const bodies = new Map(value.blocks.map(({ id, content }) => [id, content]))
  const sourceBlocks: SourceBlock[] = []
  const content = restore(value.markdown, original.main, original.converted?.main).replace(blockMarker, (line, id) => {
    const initial = original.blocks.get(id)
    const text = bodies.get(id)
    if (text === undefined) {
      // 代码围栏中未展开的旧引用仍绑定原正文，手写的单行示例则不建立新引用。
      if (!initial || initial.rendered !== undefined || sourceBlocks.some(block => block.id === id)) return escapeReferences(line)
      sourceBlocks.push({ id, content: initial.raw })
    } else {
      const body = restore(text, initial, original.converted?.blocks.get(id), id)
      sourceBlocks.push({ id, content: escapeReferences(body) })
      bodies.delete(id)
    }
    return line
  })
  return { content, sourceBlocks }
}
