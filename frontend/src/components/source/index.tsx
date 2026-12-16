import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from '@codemirror/lang-javascript'
import { markdown } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { openSearchPanel, search, searchPanelOpen } from '@codemirror/search'
import { Compartment, EditorState, type Text } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap } from '@codemirror/view'
import { Tag, styleTags, tags } from '@lezer/highlight'
import { GFM } from '@lezer/markdown'
import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { createSourceSearchPanel, sourceSearchKeymap } from './source-search-panel'
import type { ImageEdit } from '../imageCopy'
import { findDocumentImages } from '../pastedImages'
import './source-editor.css'

export type SourceEditorHandle = {
  blur(): void
  focus(): void
  captureFinishedComposition(): void
  imageEdit(id: number, paste?: ClipboardEvent): ImageEdit | undefined
}

type SourceEditorProps = {
  markdown: string
  readOnly: boolean
  appearance?: keyof typeof themes
  hidden?: boolean
  onChange: (readMarkdown: () => string) => void
  onCompositionStart: () => void
  onCompositionEnd: () => void
  ref?: Ref<SourceEditorHandle>
}

function newlineStyle(value: string) {
  return value.match(/\r\n?|\n/)?.[0] ?? '\n'
}

function sourceDraft(doc: Text, original: { text: string; doc: Text }) {
  // 撤销到原文时保留混用的 LF 和 CRLF。
  if (doc.eq(original.doc)) return original.text
  return doc.sliceString(0, doc.length, newlineStyle(original.text))
}

const themes = {
  light: EditorView.theme({}),
  dark: EditorView.theme({}, { dark: true }),
}
const codeLanguages = new Map([
  ['javascript', javascriptLanguage], ['js', javascriptLanguage], ['mjs', javascriptLanguage], ['cjs', javascriptLanguage],
  ['typescript', typescriptLanguage], ['ts', typescriptLanguage], ['mts', typescriptLanguage], ['cts', typescriptLanguage],
  ['jsx', jsxLanguage], ['tsx', tsxLanguage],
])
const quoteMark = Tag.define()
const markdownHighlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, color: 'var(--source-editor-accent)', fontWeight: '600' },
  { tag: tags.comment, color: 'var(--playground-muted)' },
  { tag: tags.quote, class: 'source-quote' },
  { tag: quoteMark, class: 'source-quote-mark' },
  { tag: [tags.link, tags.url], color: 'var(--source-editor-accent)', textDecoration: 'underline' },
  { tag: [tags.monospace, tags.labelName], color: 'var(--source-editor-code)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.contentSeparator, tags.processingInstruction], color: 'var(--playground-muted)' },
  { tag: [tags.keyword, tags.bool, tags.null], color: 'var(--source-editor-keyword)' },
  { tag: [tags.string, tags.regexp], color: 'var(--source-editor-code)' },
  { tag: [tags.number, tags.typeName], color: 'var(--source-editor-accent)' },
]))

const searchPhrases = EditorState.phrases.of({
  'current match': '当前匹配',
  'on line': '行号',
  'replaced match on line $': '已替换第 $ 行的匹配项',
  'replaced $ matches': '已替换 $ 处匹配项',
  'Go to line': '跳转到行',
  go: '跳转',
})

function editorAccess(readOnly: boolean) {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]
}

export default function SourceEditor(props: SourceEditorProps) {
  const { appearance = 'light', hidden, readOnly, ref } = props
  const mount = useRef<HTMLDivElement>(null)
  const active = useRef<{
    view: EditorView
    captureFinishedComposition(): void
    sync(markdown: string | undefined, readOnly: boolean, appearance: keyof typeof themes): void
  }>(null)
  const latest = useRef(props)

  useLayoutEffect(() => {
    const changed = !hidden && (latest.current.hidden || props.markdown !== latest.current.markdown)
    latest.current = props
    active.current?.sync(changed ? props.markdown : undefined, readOnly, appearance)
  }, [props])

  useLayoutEffect(() => {
    const parent = mount.current
    if (!parent) return

    const editorWindow = parent.ownerDocument.defaultView ?? window
    const viewport = editorWindow.visualViewport
    const touchScreen = editorWindow.matchMedia('(any-pointer: coarse)')
    const reducedMotion = editorWindow.matchMedia('(prefers-reduced-motion: reduce)')
    let layoutWidth = editorWindow.innerWidth
    let fullLayoutHeight = editorWindow.innerHeight
    let keyboardOpen = false
    let keyboardPadding = 0
    let scrollBeforeKeyboard: number | null = null
    let scrollFrame: number | null = null
    let scrollTarget = 0
    const initial = latest.current
    const access = new Compartment()
    const theme = new Compartment()
    let composition: { ended: boolean; doc?: Text; frame?: number } | undefined
    let editContext: EventTarget | null = null

    function reportChange(doc: Text) {
      // 暂存不可变快照，父组件回传同一份内容时保留光标和撤销栈。
      const input = original
      let text: string | undefined
      snapshot = () => text ??= sourceDraft(doc, input)
      latest.current.onChange(snapshot)
    }

    function captureFinishedComposition() {
      if (!composition?.ended || !composition.doc) return
      reportChange(composition.doc)
      composition.doc = undefined
    }

    function startComposition() {
      if (composition && !composition.ended) return
      if (composition?.frame !== undefined) editorWindow.cancelAnimationFrame(composition.frame)
      captureFinishedComposition()
      composition = { ended: false }
      latest.current.onCompositionStart()
    }

    function finishComposition() {
      if (!composition || composition.ended) return
      const pending = composition
      pending.ended = true
      // Android 上 CodeMirror 可能到下一帧才提交最后一个字。
      queueMicrotask(() => {
        if (composition !== pending) return
        pending.frame = editorWindow.requestAnimationFrame(() => {
          captureFinishedComposition()
          composition = undefined
          latest.current.onCompositionEnd()
        })
      })
    }

    const setKeyboardPadding = (padding: number) => {
      if (padding === keyboardPadding) return
      keyboardPadding = padding
      parent.style.paddingBlockEnd = padding ? `${padding}px` : ''
    }

    function cancelScrollAnimation() {
      if (scrollFrame !== null) editorWindow.cancelAnimationFrame(scrollFrame)
      scrollFrame = null
    }

    function releaseKeyboardScroll() {
      scrollBeforeKeyboard = null
      cancelScrollAnimation()
      if (!keyboardOpen) setKeyboardPadding(0)
    }

    function animateScroll(top: number) {
      if (scrollFrame !== null && Math.abs(top - scrollTarget) < 1) return
      cancelScrollAnimation()
      scrollTarget = top
      const from = editorWindow.scrollY
      const start = editorWindow.performance.now()
      const duration = reducedMotion.matches ? 0 : 200

      function step(now: number) {
        const progress = duration ? Math.max(0, Math.min(1, (now - start) / duration)) : 1
        const eased = 1 - (1 - progress) ** 3
        editorWindow.scrollTo({ top: from + (top - from) * eased, behavior: 'instant' })
        scrollFrame = progress < 1 ? editorWindow.requestAnimationFrame(step) : null
        if (scrollFrame === null && !keyboardOpen) releaseKeyboardScroll()
      }

      scrollFrame = editorWindow.requestAnimationFrame(step)
    }

    const revealCaretAboveKeyboard = () => {
      view.requestMeasure({
        key: revealCaretAboveKeyboard,
        read(view) {
          const { innerHeight: layoutHeight, innerWidth } = editorWindow
          fullLayoutHeight = innerWidth === layoutWidth ? Math.max(fullLayoutHeight, layoutHeight) : layoutHeight
          layoutWidth = innerWidth

          const visibleHeight = viewport?.height ?? layoutHeight
          // 部分 Android WebView 在软键盘弹出时会同时缩小两个视口。
          const layoutShrank = touchScreen.matches && layoutHeight < fullLayoutHeight - 1
          const visualShrank = visibleHeight * (viewport?.scale ?? 1) < layoutHeight - 1
          const open = layoutShrank || visualShrank
          const scrollTop = editorWindow.scrollY
          if (!open || !view.hasFocus || view.state.readOnly) return { open, scrollTop, target: scrollTop, padding: 0 }

          const visibleBottom = (viewport?.offsetTop ?? 0) + visibleHeight
          const { head, assoc } = view.state.selection.main
          const caret = view.coordsAtPos(head, assoc || 1)
          const target = caret ? scrollTop + Math.max(0, caret.bottom + 12 - visibleBottom) : scrollTop
          const scrollHeight = parent.ownerDocument.scrollingElement?.scrollHeight ?? layoutHeight
          const closedScrollLimit = Math.max(0, scrollHeight - keyboardPadding - fullLayoutHeight)
          return {
            open,
            scrollTop,
            target,
            padding: Math.ceil(Math.max(keyboardPadding, layoutHeight - visibleBottom, target - closedScrollLimit)),
          }
        },
        write({ open, scrollTop, target, padding }, view) {
          if (view.state.readOnly) {
            keyboardOpen = false
            releaseKeyboardScroll()
            return
          }

          if (open !== keyboardOpen) cancelScrollAnimation()
          keyboardOpen = open
          if (!open) {
            if (scrollBeforeKeyboard !== null && scrollTop > scrollBeforeKeyboard) animateScroll(scrollBeforeKeyboard)
            else if (scrollFrame === null) releaseKeyboardScroll()
            return
          }

          if (!view.hasFocus) {
            cancelScrollAnimation()
            return
          }

          setKeyboardPadding(padding)
          if (target - scrollTop >= 1) {
            scrollBeforeKeyboard ??= scrollTop
            animateScroll(target)
          } else {
            cancelScrollAnimation()
          }
        },
      })
    }

    function createState(doc: string, readOnly: boolean, appearance: keyof typeof themes = 'light') {
      return EditorState.create({
        doc,
        extensions: [
          access.of(editorAccess(readOnly)),
          theme.of(themes[appearance]),
          EditorView.contentAttributes.of({
            'aria-label': 'Markdown 源码',
            autocapitalize: 'off',
            autocorrect: 'off',
            spellcheck: 'false',
          }),
          EditorView.lineWrapping,
          EditorState.allowMultipleSelections.of(true),
          EditorState.tabSize.of(4),
          highlightActiveLine(),
          history(),
          keymap.of([...sourceSearchKeymap, ...historyKeymap, ...defaultKeymap]),
          search({ top: true, createPanel: createSourceSearchPanel }),
          searchPhrases,
          markdown({
            extensions: [GFM, { props: [styleTags({ QuoteMark: quoteMark })] }],
            codeLanguages: (name) => codeLanguages.get(name.toLowerCase()) ?? null,
          }),
          markdownHighlighting,
          EditorView.domEventObservers({
            blur: finishComposition,
            compositionstart: startComposition,
            compositionend: finishComposition,
          }),
          EditorView.updateListener.of((update) => {
            if (update.focusChanged || update.selectionSet || update.startState.readOnly !== update.state.readOnly) {
              revealCaretAboveKeyboard()
            }
            if (!update.docChanged) return
            if (composition) composition.doc = update.state.doc
            else reportChange(update.state.doc)
          }),
        ],
      })
    }

    const view = new EditorView({ parent, state: createState(initial.markdown, initial.readOnly, initial.appearance) })
    let original = { text: initial.markdown, doc: view.state.doc }
    let snapshot = () => initial.markdown

    editorWindow.addEventListener('resize', revealCaretAboveKeyboard)
    viewport?.addEventListener('resize', revealCaretAboveKeyboard)
    editorWindow.addEventListener('touchmove', releaseKeyboardScroll, { passive: true })
    editorWindow.addEventListener('wheel', releaseKeyboardScroll, { passive: true })

    function bindEditContext(next: EventTarget | null) {
      if (next === editContext) return
      editContext?.removeEventListener('compositionstart', startComposition)
      editContext?.removeEventListener('compositionend', finishComposition)
      editContext = next
      editContext?.addEventListener('compositionstart', startComposition)
      editContext?.addEventListener('compositionend', finishComposition)
    }

    const content = view.contentDOM as HTMLElement & { editContext?: EventTarget | null }
    bindEditContext(content.editContext ?? null)
    active.current = {
      view,
      captureFinishedComposition,
      sync(markdown, readOnly, appearance) {
        if (markdown !== undefined && markdown !== snapshot()) {
          view.setState(createState(markdown, readOnly, appearance))
          original = { text: markdown, doc: view.state.doc }
          snapshot = () => markdown
          if (!readOnly) openSearchPanel(view)
        } else {
          const effects = []
          if (view.state.readOnly !== readOnly) effects.push(access.reconfigure(editorAccess(readOnly)))
          if (theme.get(view.state) !== themes[appearance]) effects.push(theme.reconfigure(themes[appearance]))
          if (!effects.length) return
          view.dispatch({ effects })
        }
        bindEditContext(content.editContext ?? null)
      },
    }

    return () => {
      if (composition?.frame !== undefined) editorWindow.cancelAnimationFrame(composition.frame)
      composition = undefined
      editorWindow.removeEventListener('resize', revealCaretAboveKeyboard)
      viewport?.removeEventListener('resize', revealCaretAboveKeyboard)
      editorWindow.removeEventListener('touchmove', releaseKeyboardScroll)
      editorWindow.removeEventListener('wheel', releaseKeyboardScroll)
      cancelScrollAnimation()
      setKeyboardPadding(0)
      bindEditContext(null)
      view.destroy()
      active.current = null
    }
  }, [])

  useLayoutEffect(() => {
    const view = active.current?.view
    if (hidden || !view) return

    if (!readOnly && !searchPanelOpen(view.state)) openSearchPanel(view)
    view.requestMeasure()
  }, [hidden, readOnly])

  useImperativeHandle(ref, () => ({
    blur() { active.current?.view.contentDOM.blur() },
    focus() { active.current?.view.focus() },
    captureFinishedComposition() { active.current?.captureFinishedComposition() },
    imageEdit(id, paste) {
      const view = active.current?.view
      if (!view || view.state.readOnly || view.composing) return
      const { state } = view
      const text = paste?.clipboardData?.getData('text/plain')
      if (paste && (!view.contentDOM.contains(paste.target as Node) || !text?.includes('/api/assets/doc-'))) return

      // 在粘贴后的上下文中识别图片，避免在代码块里粘贴示例时改写地址。
      const change = text ? state.replaceSelection(text) : undefined
      const next = change ? state.update(change) : undefined
      let images = findDocumentImages((next?.newDoc ?? state.doc).toString(), id, location.origin)
      if (next) {
        const inserted: { from: number; to: number }[] = []
        next.changes.iterChangedRanges((_a, _b, from, to) => inserted.push({ from, to }))
        images = images.filter(image => inserted.some(range => image.from >= range.from && image.to <= range.to))
      }
      return {
        sources: images.map(image => image.source),
        apply(urls) {
          if (active.current?.view !== view || view.state.doc !== state.doc) return false
          const changes = images.flatMap(({ from, to, source }) => {
            const insert = urls.get(source)
            return insert ? [{ from, to, insert }] : []
          })
          // 插入和改写合为一次操作，撤销时直接回到粘贴前。
          if (change) view.dispatch(change, { changes, sequential: true, userEvent: 'input.paste', scrollIntoView: true })
          else view.dispatch({ changes })
          return true
        },
      }
    },
  }), [])

  return <div ref={mount} className="wiki-source-editor" data-appearance={appearance} hidden={hidden} />
}
