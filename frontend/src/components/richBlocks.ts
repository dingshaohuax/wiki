import { secretBlock, secretContainers } from '../api/blocks.ts'
import type { RichEditor } from '../pages/readerNavigation'
import { replaceAssetLink } from './documentLinks.ts'

// 同一个 Markdown 文档的各段可能使用不同换行或编辑器无法往返的写法。
// 只在对应段发生实际编辑时采用编辑器的序列化结果。
function segments(markdown: string) {
  const plain: string[] = []
  const blocks = secretContainers(markdown)
  let offset = 0
  for (const { from, to } of blocks) {
    plain.push(markdown.slice(offset, from))
    offset = to
  }
  plain.push(markdown.slice(offset))
  return { plain, blocks }
}

export function richSnapshot(editor: RichEditor, content: string) {
  return { raw: segments(content), rendered: segments(editor.getMarkdown()) }
}

type Snapshot = ReturnType<typeof richSnapshot>
export type RichSnapshot = Snapshot & { converted?: Snapshot }

export function richDraft(editor: RichEditor, original: RichSnapshot, raw?: string, transaction?: RichEditor['state']['tr']) {
  const markdown = editor.getMarkdown()
  const ids: string[] = []
  editor.state.doc.forEach(node => {
    if (node.type.name === 'customContainer' && node.attrs.kind === secretBlock.name) ids.push(node.attrs.attributes.id)
  })

  const step = transaction?.steps.length === 1 ? transaction.steps[0] : undefined
  if (raw && editor.markdown && transaction && step && 'attr' in step && (step.attr === 'src' || step.attr === 'url')) {
    const before = editor.markdown.serialize(transaction.before.toJSON())
    const next = before !== raw && replaceAssetLink(raw, before, markdown)
    if (next && editor.markdown.serialize(editor.markdown.parse(next)) === markdown) return { content: next, ids }
  }

  const current = segments(markdown)
  const { converted } = original
  const snapshots = converted ? [converted, original] : [original]
  function restore(text: string, get: (parts: Snapshot['raw']) => string | undefined) {
    for (const snapshot of snapshots) {
      if (get(snapshot.rendered) === text) return get(snapshot.raw) ?? text
    }
    const newline = get(original.raw)?.match(/\r\n?|\n/)?.[0] ?? '\n'
    return text.replace(/\r\n?|\n/g, newline)
  }

  const parts: string[] = []
  let index = 0
  for (const { attrs, raw } of current.blocks) {
    parts.push(restore(current.plain[index], doc => doc.plain[index]),
      restore(raw, doc => doc.blocks.find(node => node.attrs.id === attrs.id)?.raw))
    index++
  }
  parts.push(restore(current.plain[index], doc => doc.plain[index]))
  return { content: parts.join(''), ids }
}
