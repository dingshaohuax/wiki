import { EditorState, StateField, Text } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { blockMarker } from '../../api/blocks.ts'

export type SourceBlock = { id: string; content: string }
export type SourceValue = { markdown: string; blocks?: SourceBlock[] }

const footer = ':::'

function original(text: string) {
  return { text, doc: Text.of(text.split(/\r\n?|\n/)) }
}

function draft(doc: Text, initial: ReturnType<typeof original>) {
  // 撤销到原文时保留各自混用的 LF 和 CRLF。
  if (doc.eq(initial.doc)) return initial.text
  return doc.sliceString(0, doc.length, initial.text.match(/\r\n?|\n/)?.[0] ?? '\n')
}

type BlockRange = {
  id: string
  header: string
  initial: ReturnType<typeof original>
  from: number
  to: number
}

// from、to 指向块正文的起止位置。由 CodeMirror 跟踪，不根据输入中的 ::: 推测结束位置。
const ranges = StateField.define<BlockRange[]>({
  create: () => [],
  update(value, { changes }) {
    if (changes.empty) return value
    return value.map(block => ({
      ...block, from: changes.mapPos(block.from, -1), to: changes.mapPos(block.to, 1),
    }))
  },
})

const protect = EditorState.changeFilter.of(tr => {
  const { startState, changes } = tr
  if (startState.readOnly) return false
  for (const { from, to, header } of startState.field(ranges)) {
    // 保护分隔行，允许在整个块的前后插入新行，包含文档首尾的块。
    const start = from - 1 - header.length
    const end = to + 1 + footer.length
    if (changes.touchesRange(start + 1, from - 1) || changes.touchesRange(to + 1, end - 1)) return false
    if (changes.touchesRange(start)) {
      const pos = changes.mapPos(start, 1)
      if (tr.newDoc.lineAt(pos).from !== pos) return false
    }
    if (changes.touchesRange(end)) {
      const pos = changes.mapPos(end, -1)
      if (tr.newDoc.lineAt(pos).to !== pos) return false
    }
  }
  // 粘贴整个展开块会把私密内容放进普通正文。
  let valid = true
  changes.iterChanges((_a, _b, _c, _d, text) => {
    if (text.toString().match(blockMarker)) valid = false
  })
  return valid
})

const boundary = Decoration.line({ class: 'source-block-boundary', attributes: { title: '请在可视化模式中移动或删除加密块' } })
const body = Decoration.mark({ class: 'source-block-body' })
const decorations = EditorView.decorations.compute([ranges], state => Decoration.set(
  state.field(ranges).flatMap(({ from, to, header }) => [
    boundary.range(from - 1 - header.length),
    ...(from < to ? [body.range(from, to)] : []),
    boundary.range(to + 1),
  ]),
))

export function sourceDocument({ markdown, blocks }: SourceValue) {
  const main = original(markdown)
  const entries: BlockRange[] = []
  let doc = main.doc
  if (blocks?.length) {
    const contents = new Map(blocks.map(({ id, content }) => [id, content]))
    let offset = 0
    for (const match of main.doc.toString().matchAll(blockMarker)) {
      const [header, id] = match
      const content = contents.get(id)
      if (content === undefined) continue
      const initial = original(content)
      const pos = match.index + offset + header.length
      const inserted = Text.of(['', ...initial.doc.toJSON(), footer])
      doc = doc.replace(pos, pos, inserted)
      entries.push({ id, header, initial, from: pos + 1, to: pos + 1 + initial.doc.length })
      offset += inserted.length
    }
  }

  function read(state: EditorState): SourceValue {
    const current = state.field(ranges)
    if (!current.length) return { markdown: draft(state.doc, main) }
    let parent = state.doc
    const updated: SourceBlock[] = []
    // 倒序折叠，前面块的坐标保持不变。父文档只带占位符。
    for (let i = current.length - 1; i >= 0; i--) {
      const { from, to, id, initial } = current[i]
      updated.push({ id, content: draft(state.doc.slice(from, to), initial) })
      parent = parent.replace(from - 1, to + 1 + footer.length, Text.empty)
    }
    return { markdown: draft(parent, main), blocks: updated.reverse() }
  }

  return { doc, extensions: [ranges.init(() => entries), protect, decorations], read }
}

export function sameSource(a: SourceValue, b: SourceValue) {
  const left = a.blocks ?? []
  const right = b.blocks ?? []
  if (a.markdown !== b.markdown || left.length !== right.length) return false
  if (!left.length) return true
  const contents = new Map(left.map(block => [block.id, block.content]))
  return right.every(block => contents.get(block.id) === block.content)
}
