import { invertedEffects } from '@codemirror/commands'
import { ChangeSet, EditorState, StateEffect, StateField, Text, type ChangeSpec, type Transaction } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { serializeMarkdownBlock, type CustomBlockAttributes } from '@dingshaohuax/md-editor/markdown'
import { isBlockId, secretBlock, secretContainers } from '../../api/blocks.ts'

export type SourceValue = { markdown: string; ids: string[] }

// start、end 指向首尾围栏行首，from、to 分别指向正文起点和整个容器末尾。
type BlockRange = {
  start: number; from: number; end: number; to: number
  id: string; rawId?: string; correction?: ChangeSpec
}
type Layout = { ranges: BlockRange[]; endings?: string[] }

function changeId(doc: Text, start: number, attrs: CustomBlockAttributes, id: string) {
  const line = doc.lineAt(start)
  const header = serializeMarkdownBlock({ name: secretBlock.name, attrs: { ...attrs, id } })
  return { from: start + line.text.indexOf(secretBlock.name), to: line.to, insert: header.slice(3) }
}

function parseSource(doc: Text, previous: BlockRange[] = [], tr?: Transaction): BlockRange[] {
  const matches = secretContainers(doc.toString())
  // 在原块之前插入副本时，原块仍优先保留权限。
  const mapped = new Map(tr && previous.map(block => [doc.lineAt(tr.changes.mapPos(block.start, 1)).from, block]))
  const retained = matches.map(({ from, attrs }) => {
    const old = mapped.get(from)
    if (old && (old.rawId === attrs.id || (old.correction && !isBlockId(attrs.id)))) return old.id
  })
  const used = new Set(retained)
  return matches.map(({ from: start, to, attrs }, i) => {
    const rawId = attrs.id
    const id = retained[i] ?? (isBlockId(rawId) && !used.has(rawId) ? rawId : secretBlock.create().id)
    used.add(id)
    // 手写过程中只修正回传值，避免打断正在编辑的属性。
    const correction = rawId === id ? undefined : changeId(doc, start, attrs, id)
    return { start, from: doc.lineAt(start).to + 1, end: doc.lineAt(to).from, to, id, rawId, correction }
  })
}

// CodeMirror 内部统一使用 LF。只有混合换行的文档需要跟踪每行的原始换行符。
function mapEndings(endings: string[], tr: Transaction, fallback: string) {
  const result: string[] = []
  let line = 0
  tr.changes.iterChanges((from, to, _a, _b, insert) => {
    const first = tr.startState.doc.lineAt(from).number - 1
    const last = tr.startState.doc.lineAt(to).number - 1
    if (last - first === insert.lines - 1) return
    while (line < first) result.push(endings[line++])
    for (let i = 0; i < insert.lines - 1; i++) {
      result.push(endings[Math.min(first + i, last)] ?? endings[last - 1] ?? fallback)
    }
    line = last
  })
  return line || result.length ? result.concat(endings.slice(line)) : endings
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
    const width = serializeMarkdownBlock({ name: secretBlock.name, content }).indexOf(secretBlock.name)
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

export function sourceDocument(markdown: string) {
  const doc = Text.of(markdown.split(/\r\n?|\n/))
  const breaks = markdown.match(/\r\n?|\n/g) ?? []
  const separator = breaks[0] ?? '\n'
  const endings = breaks.some(value => value !== separator) ? breaks : undefined

  // 剪切后粘贴同一块保留授权。副本直接在源码中获得独立 ID，方便再次剪切和撤销。
  const cut = new Map<string, string>()
  const restore = StateEffect.define<Layout>({ map: () => undefined })
  const layout = StateField.define<Layout>({
    create: () => ({ ranges: parseSource(doc), endings }),
    update(value, tr) {
      if (!tr.docChanged) return value
      if (tr.isUserEvent('delete.cut')) {
        cut.clear()
        for (const block of value.ranges) {
          if (tr.changes.touchesRange(block.start, block.to)) {
            cut.set(tr.startState.sliceDoc(block.start, block.to), block.id)
          }
        }
      }
      return tr.effects.find(effect => effect.is(restore))?.value ?? {
        ranges: parseSource(tr.newDoc, value.ranges, tr),
        endings: value.endings && mapEndings(value.endings, tr, separator),
      }
    },
  })
  const history = invertedEffects.of(tr => {
    const previous = tr.startState.field(layout)
    return tr.docChanged && (previous.endings || previous.ranges.length) ? [restore.of(previous)] : []
  })
  const widen = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged) return tr
    const changes = widenFences(tr, tr.startState.field(layout).ranges)
    return changes.length ? [tr, { changes, sequential: true }] : tr
  })
  const paste = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !tr.isUserEvent('input.paste')) return tr
    const used = new Set(tr.startState.field(layout).ranges.map(block => block.id))
    const changes: ChangeSpec[] = []
    for (const { from, attrs, raw } of secretContainers(tr.newDoc.toString())) {
      let inserted = false
      tr.changes.iterChangedRanges((_a, _b, start, end) => {
        if (start <= from + raw.indexOf(':::') && from + raw.trimEnd().length <= end) inserted = true
      })
      if (!inserted) continue
      const moved = cut.get(raw)
      const id = moved && !used.has(moved) ? moved : secretBlock.onDuplicate().id
      used.add(id)
      if (id !== attrs.id) changes.push(changeId(tr.newDoc, from, attrs, id))
    }
    return changes.length ? [tr, { changes, sequential: true }] : tr
  })
  const decorations = EditorView.decorations.compute([layout], state => Decoration.set(
    state.field(layout).ranges.flatMap(({ start, from, end }) => [
      boundary.range(start),
      ...(from < end - 1 ? [body.range(from, end - 1)] : []),
      boundary.range(end),
    ]),
  ))

  function read(state: EditorState): SourceValue {
    const { ranges, endings } = state.field(layout)
    const corrections = state.readOnly ? [] : ranges.flatMap(block => block.correction ?? [])
    const output = corrections.length ? ChangeSet.of(corrections, state.doc.length).apply(state.doc) : state.doc
    let line = 0
    const markdown = endings ? output.toString().replace(/\n/g, () => endings[line++]) : output.sliceString(0, output.length, separator)
    return { markdown, ids: state.readOnly ? [] : ranges.map(block => block.id) }
  }

  const readOnly = EditorState.changeFilter.of(tr => !tr.startState.readOnly)
  return { doc, extensions: [layout, history, readOnly, paste, widen, decorations], read }
}
