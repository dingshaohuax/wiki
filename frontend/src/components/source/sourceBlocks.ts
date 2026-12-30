import { invertedEffects } from '@codemirror/commands'
import { ChangeSet, EditorState, StateEffect, StateField, Text, type Transaction } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { blockMarker, secretBlock } from '../../api/blocks.ts'

export type SourceBlock = { id: string; content: string }
export type SourceValue = { markdown: string; blocks?: SourceBlock[] }

const footer = ':::'

function original(text: string) {
  return { text, doc: Text.of(text.split(/\r\n?|\n/)) }
}

function draft(doc: Text, initial?: ReturnType<typeof original>) {
  // 撤销到原文时保留各自混用的 LF 和 CRLF。
  if (initial && doc.eq(initial.doc)) return initial.text
  return doc.sliceString(0, doc.length, initial?.text.match(/\r\n?|\n/)?.[0] ?? '\n')
}

// start、end 分别指向开始行、结束行的行首。from 是块正文起点。
type BlockRange = { start: number; from: number; end: number; id: string; rawId: string }
type Layout = { ranges: BlockRange[]; literals: number[] }

function parseSource(previous: Layout, tr: Transaction, lengths: Map<string, number>): Layout {
  const text = tr.newDoc.toString()
  const ranges: BlockRange[] = []
  const literals: number[] = []
  if (!text.includes(':::secret{')) return { ranges, literals }

  // 原有分隔行随编辑移动。块内的代码、提示框等也可能含有独占一行的 :::。
  const mapped = new Map(previous.ranges.map(block => [tr.changes.mapPos(block.start, 1), block]))
  const headers = Array.from(text.matchAll(blockMarker))
  const used = new Set<string>()
  for (const match of headers) {
    const block = mapped.get(match.index)
    if (block?.rawId === match[1]) used.add(block.id)
  }
  for (const [i, match] of headers.entries()) {
    const [line, rawId] = match
    const start = match.index
    const from = start + line.length + 1
    const limit = headers[i + 1]?.index ?? text.length
    const old = mapped.get(start)
    let end = old ? tr.changes.mapPos(old.end, 1) : from + (lengths.get(rawId) ?? -1)
    if (end < from || end >= limit || text[end - 1] !== '\n' || !text.startsWith(footer, end) ||
      (end + footer.length !== text.length && text[end + footer.length] !== '\n')) {
      const closing = /^:::$/m.exec(text.slice(from, limit))
      if (!closing) {
        // 没有配对的结束行时，按 Markdown 字面量保存，避免产生空引用。
        literals.push(start + line.indexOf(':::'))
        continue
      }
      end = from + closing.index
    }
    // 同文档内移动保留 ID，复制或从外部粘贴的整块使用独立 ID。
    let id = rawId
    if (old?.rawId === rawId) id = old.id
    else if (used.has(id) || (tr.isUserEvent('input.paste') && !lengths.has(rawId))) id = secretBlock.create()
    used.add(id)
    ranges.push({ start, from, end, id, rawId })
  }
  return { ranges, literals }
}

const boundary = Decoration.line({ class: 'source-block-boundary' })
const body = Decoration.mark({ class: 'source-block-body' })

export function sourceDocument({ markdown, blocks }: SourceValue) {
  const main = original(markdown)
  const initial = new Map(blocks?.map(({ id, content }) => [id, original(content)]))
  const entries: BlockRange[] = []
  let doc = main.doc
  if (initial.size) {
    let offset = 0
    for (const match of main.doc.toString().matchAll(blockMarker)) {
      const [header, id] = match
      const content = initial.get(id)
      if (!content) continue
      const start = match.index + offset
      const from = start + header.length + 1
      const inserted = Text.of(['', ...content.doc.toJSON(), footer])
      doc = doc.replace(from - 1, from - 1, inserted)
      entries.push({ start, from, end: from + content.doc.length + 1, id, rawId: id })
      offset += inserted.length
    }
  }

  // 剪切后再粘贴时按最近一次正文长度找结束行，保留块内的 :::。
  const lengths = new Map<string, number>()
  // 撤销时一并恢复边界和副本 ID。合并连续输入时，只保留最早的快照。
  const restore = StateEffect.define<Layout>({ map: () => undefined })
  const layout = StateField.define<Layout>({
    create: () => ({ ranges: entries, literals: [] }),
    update(value, tr) {
      if (!tr.docChanged) return value
      for (const block of value.ranges) lengths.set(block.id, block.end - block.from)
      const snapshot = tr.effects.find(effect => effect.is(restore))
      return snapshot?.value ?? parseSource(value, tr, lengths)
    },
  })
  const history = invertedEffects.of(tr => {
    const previous = tr.startState.field(layout)
    return tr.docChanged && (previous.ranges.length || previous.literals.length) ? [restore.of(previous)] : []
  })
  const decorations = EditorView.decorations.compute([layout], state => Decoration.set(
    state.field(layout).ranges.flatMap(({ start, from, end }) => [
      boundary.range(start),
      ...(from < end - 1 ? [body.range(from, end - 1)] : []),
      boundary.range(end),
    ]),
  ))

  function read(state: EditorState): SourceValue {
    const { ranges, literals } = state.field(layout)
    if (!ranges.length && !literals.length) return { markdown: draft(state.doc, main) }
    const edits = literals.map(from => ({ from, to: from, insert: '\\' }))
    const updated = ranges.map(({ start, from, end, id, rawId }) => {
      const content = draft(state.doc.slice(from, Math.max(from, end - 1)), initial.get(id))
      const header = state.sliceDoc(start, from - 1).replace(rawId, id)
      edits.push({ from: start, to: end + footer.length, insert: header })
      return { id, content }
    })
    const parent = ChangeSet.of(edits, state.doc.length).apply(state.doc)
    return { markdown: draft(parent, main), blocks: updated }
  }

  const readOnly = EditorState.changeFilter.of(tr => !tr.startState.readOnly)
  return { doc, extensions: [layout, history, readOnly, decorations], read }
}

export function sameSource(a: SourceValue, b: SourceValue) {
  const left = a.blocks ?? []
  const right = b.blocks ?? []
  if (a.markdown !== b.markdown || left.length !== right.length) return false
  if (!left.length) return true
  const contents = new Map(left.map(block => [block.id, block.content]))
  return right.every(block => contents.get(block.id) === block.content)
}
