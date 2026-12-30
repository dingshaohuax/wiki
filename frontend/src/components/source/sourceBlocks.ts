import { invertedEffects } from '@codemirror/commands'
import { EditorState, StateEffect, StateField, Text, type ChangeSpec, type Transaction } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { parseMarkdownBlocks, serializeMarkdownBlock } from '@dingshaohuax/md-editor/markdown'
import { blockMarker, blockReference, escapeReferences, isBlockId, secretBlock } from '../../api/blocks.ts'

export type SourceBlock = { id: string; content: string }
export type SourceValue = { markdown: string; blocks?: SourceBlock[] }

function original(text: string) {
  return { text, doc: Text.of(text.split(/\r\n?|\n/)) }
}

function draft(doc: Text, initial?: ReturnType<typeof original>) {
  // 撤销到原文时保留各自混用的 LF 和 CRLF。
  if (initial && doc.eq(initial.doc)) return initial.text
  return doc.sliceString(0, doc.length, initial?.text.match(/\r\n?|\n/)?.[0] ?? '\n')
}

function containers(text: string) {
  return text.includes(':::') && text.includes('secret') ? parseMarkdownBlocks(text, [secretBlock]) : []
}

function container(id: string, content: string) {
  return serializeMarkdownBlock({ name: 'secret', attrs: { id }, content })
}

// start、end 指向首尾围栏行首，to 指向整个容器末尾。
type BlockRange = { start: number; from: number; end: number; to: number; id: string; rawId?: string }

function parseSource(doc: Text, previous: BlockRange[] = [], tr?: Transaction) {
  const matches = containers(doc.toString())
  const mapped = new Map(tr && previous.map(block => [tr.changes.mapPos(block.start, 1), block]))
  const used = new Set<string>()
  // 在原块之前插入副本时，原块仍优先保留权限。
  for (const { from, attrs } of matches) {
    const old = mapped.get(from)
    if (old && old.rawId === attrs.id) used.add(old.id)
  }
  return matches.map(({ from: start, to, attrs }) => {
    const old = mapped.get(start)
    const rawId = attrs.id
    // 手动输入 ID 时不替换正在编辑的行。
    const id = old && old.rawId === rawId ? old.id
      : isBlockId(rawId) && !used.has(rawId) ? rawId : secretBlock.create().id
    used.add(id)
    return { start, from: doc.lineAt(start).to + 1, end: doc.lineAt(to).from, to, id, rawId }
  })
}

// 只在正文内插入了可提前结束容器的行时加宽。直接编辑、删除围栏完全由作者决定。
function widenFences(tr: Transaction, ranges: BlockRange[]) {
  const changes: ChangeSpec[] = []
  for (const block of ranges) {
    if (!tr.changes.touchesRange(block.from, block.end)) continue
    const start = tr.changes.mapPos(block.start, 1)
    const end = tr.changes.mapPos(block.end, 1)
    const opening = tr.newDoc.lineAt(start)
    const closing = tr.newDoc.lineAt(end)
    if (opening.from !== start || closing.from !== end || opening.to + 1 >= end ||
      opening.text !== tr.startState.doc.lineAt(block.start).text ||
      closing.text !== tr.startState.doc.lineAt(block.end).text) continue
    const content = tr.newDoc.sliceString(opening.to + 1, end - 1)
    if (!content.includes(':::')) continue
    const width = container(block.id, content).indexOf('secret')
    for (const line of [opening, closing]) {
      const fence = /:+/.exec(line.text)!
      if (width > fence[0].length) {
        changes.push({ from: line.from + fence.index + fence[0].length, insert: ':'.repeat(width - fence[0].length) })
      }
    }
  }
  return changes
}

const boundary = Decoration.line({ class: 'source-block-boundary' })
const body = Decoration.mark({ class: 'source-block-body' })

export function sourceDocument({ markdown, blocks }: SourceValue) {
  const main = original(markdown)
  const initial = new Map(blocks?.map(({ id, content }) => [id, original(content)]))
  const references = new Map<string, string>()
  const separate = new Set<string>()
  const fallback = new Set<string>()
  const source = main.doc.toString()
  // 列表和引用的续行需要空行。代码围栏等仍然遮住的块保留原引用，绝不展开为普通正文。
  let text = source
  while (initial.size) {
    const expanded = new Map<number, { id: string; raw: string }>()
    let offset = 0
    text = source.replace(blockMarker, (line, id, start) => {
      const content = initial.get(id)
      if (!content || fallback.has(id)) return line
      references.set(id, line)
      const raw = container(id, content.doc.toString())
      const before = separate.has(id) ? '\n' : ''
      expanded.set(start + offset + before.length, { id, raw })
      offset += before.length + raw.length - line.length
      return before + raw
    })
    for (const { from, raw } of containers(text)) {
      if (expanded.get(from)?.raw === raw) expanded.delete(from)
    }
    if (!expanded.size) break
    for (const { id } of expanded.values()) {
      if (separate.has(id)) fallback.add(id)
      else separate.add(id)
    }
  }
  const doc = Text.of(text.split('\n'))

  // 剪切后粘贴同一块保留授权。副本直接在源码中获得独立 ID，方便再次剪切和撤销。
  const cut = new Map<string, string>()
  const restore = StateEffect.define<BlockRange[]>({ map: () => undefined })
  const layout = StateField.define<BlockRange[]>({
    create: () => parseSource(doc),
    update(value, tr) {
      if (!tr.docChanged) return value
      if (tr.isUserEvent('delete.cut')) {
        cut.clear()
        for (const block of value) {
          if (tr.changes.touchesRange(block.start, block.to)) {
            cut.set(tr.startState.sliceDoc(block.start, block.to), block.id)
          }
        }
      }
      return tr.effects.find(effect => effect.is(restore))?.value ?? parseSource(tr.newDoc, value, tr)
    },
  })
  const history = invertedEffects.of(tr => {
    const previous = tr.startState.field(layout)
    return tr.docChanged && previous.length ? [restore.of(previous)] : []
  })
  const widen = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged) return tr
    const changes = widenFences(tr, tr.startState.field(layout))
    return changes.length ? [tr, { changes, sequential: true }] : tr
  })
  const paste = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !tr.isUserEvent('input.paste')) return tr
    const used = new Set(tr.startState.field(layout).map(block => block.id))
    const changes: ChangeSpec[] = []
    for (const { from, attrs, raw } of containers(tr.newDoc.toString())) {
      let inserted = false
      tr.changes.iterChangedRanges((_a, _b, start, end) => {
        if (start <= from + raw.indexOf(':::') && from + raw.trimEnd().length <= end) inserted = true
      })
      if (!inserted) continue
      const moved = cut.get(raw)
      const id = moved && !used.has(moved) ? moved : secretBlock.onDuplicate().id
      used.add(id)
      if (id === attrs.id) continue
      const header = tr.newDoc.lineAt(from)
      const opening = serializeMarkdownBlock({ name: 'secret', attrs: { ...attrs, id } })
      changes.push({ from: from + header.text.indexOf('secret'), to: header.to, insert: opening.slice(3) })
    }
    return changes.length ? [tr, { changes, sequential: true }] : tr
  })
  const decorations = EditorView.decorations.compute([layout], state => Decoration.set(
    state.field(layout).flatMap(({ start, from, end }) => [
      boundary.range(start),
      ...(from < end - 1 ? [body.range(from, end - 1)] : []),
      boundary.range(end),
    ]),
  ))

  function read(state: EditorState): SourceValue {
    const ranges = state.field(layout)
    if (!ranges.length && !fallback.size) return { markdown: escapeReferences(draft(state.doc, main)) }
    const updated: SourceBlock[] = []
    const active = new Set(ranges.map(block => block.id))
    let offset = 0
    const plain = (to: number) => state.sliceDoc(offset, to).replace(blockMarker, (line, id) => {
      if (!fallback.has(id) || active.has(id)) return escapeReferences(line)
      active.add(id)
      updated.push({ id, content: initial.get(id)!.text })
      return line
    })
    const parts: string[] = []
    for (const { start, from, end, to, id } of ranges) {
      const padded = separate.has(id) && state.sliceDoc(Math.max(start - 2, 0), start) === '\n\n'
      parts.push(plain(start - Number(padded)), references.get(id) ?? blockReference(id))
      const content = draft(state.doc.slice(from, Math.max(from, end - 1)), initial.get(id))
      updated.push({ id, content: escapeReferences(content) })
      offset = to
    }
    parts.push(plain(state.doc.length))
    const markdown = draft(Text.of(parts.join('').split('\n')), main)
    return updated.length ? { markdown, blocks: updated } : { markdown }
  }

  const readOnly = EditorState.changeFilter.of(tr => !tr.startState.readOnly)
  return { doc, extensions: [layout, history, readOnly, paste, widen, decorations], read }
}

export function sameSource(a: SourceValue, b: SourceValue) {
  const left = a.blocks ?? []
  const right = b.blocks ?? []
  if (a.markdown !== b.markdown || left.length !== right.length) return false
  if (!left.length) return true
  const contents = new Map(left.map(block => [block.id, block.content]))
  return right.every(block => contents.get(block.id) === block.content)
}
