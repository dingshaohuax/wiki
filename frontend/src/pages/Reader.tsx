import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type MouseEvent } from 'react'
import Editor, { scrollToAnchor, type EditorOutlineItem, type EditorTheme } from '@dingshaohuax/md-editor'
import {
  LuArrowLeft, LuArrowRight, LuBookOpen, LuChevronDown, LuClock3,
  LuEyeOff, LuFilePlus2, LuMenu,
} from 'react-icons/lu'
import { request, uploadFile, type Article, type Book, type DocumentNode, type DocumentPlacement, type DocumentSummary } from '../api/wiki'
import DocumentDialog, { type DocumentAction } from '../components/DocumentDialog'
import DocumentSidebar from '../components/DocumentSidebar'
import { documentTree, findChapter, flatten, type Move } from './documentTree'
import ReaderTools, { type Mode } from '../components/ReaderTools'
import type { SourceEditorHandle } from '../components/source'
import useDocument, { untitled } from './useDocument'
import ReaderOutline, { OutlineProgress } from '../components/ReaderOutline'
import ReaderSkeleton, { DocumentSkeleton } from '../components/ReaderSkeleton'

const SourceEditor = lazy(() => import('../components/source'))
const preference = 'wiki:editable'
const unavailable = '这篇文档暂不可见'
type Manual = { book: Book; documents: DocumentSummary[] }
type Operation = { state: 'saving' | 'error' | 'feedback'; message: string } | { state: 'saved'; savedAt: number }
type RichEditor = Parameters<typeof scrollToAnchor>[0]

function getArticle(id: number, editing: boolean) {
  return request<Article>(`/api/documents/${id}${editing ? '' : '?readonly=true'}`)
}

function withTitle(manual: Manual, { id, title, updatedAt, version }: Article) {
  const documents = manual.documents.map(d => d.id === id ? { ...d, title, updatedAt, version } : d)
  return { ...manual, documents }
}

export default function Reader({ path, docKey, admin, appearance }: { path: string; docKey?: string; admin: boolean; appearance: EditorTheme }) {
  const [page, setPage] = useState<Manual>()
  const [error, setError] = useState('')
  const [mode, setMode] = useState<Mode>(() => {
    try { if (admin && localStorage.getItem(preference) === 'true') return 'write' } catch { /* 可禁用本地存储 */ }
    return 'read'
  })
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<DocumentAction>()
  const [dialogError, setDialogError] = useState('')
  const [operation, setOperation] = useState<Operation>()
  const [moves, setMoves] = useState<Move[]>([])
  const queue = useRef<Move[]>([])
  const importInput = useRef<HTMLInputElement>(null)
  const importParent = useRef<number | null>(null)
  const [outline, setOutline] = useState<EditorOutlineItem[]>()
  const [anchor, setAnchor] = useState<string | null>(null)
  const [panel, setPanel] = useState('')
  const [loading, setLoading] = useState<{ id: number; slow?: boolean }>()
  const navigation = useRef(0)
  const historyIndex = useRef<number>(history.state?.chapterIndex ?? 0)
  const title = useRef<HTMLTextAreaElement>(null)
  const instance = useRef<RichEditor | null>(null)
  const original = useRef({ raw: '', rendered: '' })
  const sourceInput = useRef<SourceEditorHandle>(null)
  const [sourceLoaded, setSourceLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [visualKey, setVisualKey] = useState(0)
  const sourceChanged = useRef(false)
  const composing = useRef(false)
  const afterComposition = useRef<() => void>(null)
  const { article, open, update: updateDraft, flush, dirty, saving, failure, saveStatus, setComposing } =
    useDocument(saved => setPage(prev => prev && withTitle(prev, saved)))
  const locked = busy || loading !== undefined
  const editing = mode !== 'read'
  const source = mode === 'source'
  const base = `/book/${path}`
  const name = article?.title.trim() || untitled

  const { roots, documents } = useMemo(() => {
    const nodes = documentTree(page?.documents ?? [], moves)
    const documents = flatten(nodes)
    const current = documents.find(node => node.id === article?.id)
    if (current) current.title = name
    return { roots: nodes, documents }
  }, [page, moves, article?.id, name])
  const index = documents.findIndex(d => d.id === article?.id)
  const current = documents[index]
  const moving = moves.length > 0
  const href = (node: DocumentSummary) => base + '/' + encodeURIComponent(node.slug || node.id)

  function update(changes: Parameters<typeof updateDraft>[0]) {
    setOperation(undefined)
    updateDraft(changes)
  }

  function save() {
    setOperation(undefined)
    finishInput(() => void flush(true))
  }

  useEffect(() => {
    if (!moving && !saving && !dirty) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [moving, saving, dirty])

  function show(doc?: Article, waitForEditor = false) {
    open(doc)
    setRevision(n => n + 1)
    setSourceLoaded(source)
    sourceChanged.current = false
    setOutline(waitForEditor ? undefined : [])
    setAnchor(null)
    setError('')
    window.scrollTo(0, 0)
  }

  async function loadManual(editing: boolean, key?: string, existing?: Article) {
    const manual = await request<Manual>(`/api/books/${encodeURIComponent(path)}${editing ? '' : '?readonly=true'}`)
    const chapter = findChapter(flatten(documentTree(manual.documents)), key)
    // 切换读写时，目录仍包含当前文档就保留编辑器和撤销记录。
    const doc = chapter && (chapter.id === existing?.id ? existing : await getArticle(chapter.id, editing))
    return { manual, doc, error: key && !doc ? unavailable : '' }
  }

  useEffect(() => {
    let active = true
    loadManual(editing, docKey).then(({ manual, doc, error }) => {
      if (!active) return
      setPage(manual)
      open(doc)
      setError(error)
    }).catch(e => {
      if (active) setError(docKey && e.status === 404 ? unavailable : e.message)
    })
    return () => { active = false }
  }, [path, docKey])

  // 历史条目保留稳定的 ID，改过 Slug 后也能返回原文。
  useEffect(() => {
    if (current) history.replaceState({ ...history.state, chapterId: current.id }, '', href(current) + location.hash)
  }, [current?.id, current?.slug])

  useEffect(() => {
    if (page) document.title = [article && name, page.book.title, '知屿 Wiki'].filter(Boolean).join(' · ')
  }, [name, article?.id, page?.book.title])

  function finishInput(action: () => void) {
    if (!composing.current) return action()
    afterComposition.current = action
    sourceInput.current?.blur()
  }
  function compositionStart() {
    composing.current = true
    setComposing(true)
  }
  function compositionEnd() {
    composing.current = false
    setComposing(false)
    const action = afterComposition.current
    afterComposition.current = null
    action?.()
  }

  const onHistory = useEffectEvent(() => {
    if (!page) return
    const index = history.state?.chapterIndex ?? 0
    if (index === historyIndex.current) {
      navigation.current++
      setLoading(undefined)
      return
    }
    const key = location.pathname.split('/')[3]
    const id = history.state?.chapterId ?? findChapter(documents, key)?.id
    if ((id || key) && !documents.some(d => d.id === id)) {
      if (!editing) {
        location.reload()
        return
      }
      // 删除后浏览器里仍可能留有旧地址，让该条目指向现在的文档。
      historyIndex.current = index
      history.replaceState({ chapterIndex: index, chapterId: current?.id }, '', current ? href(current) : base)
      return
    }
    finishInput(() => void selectDocument(id, index))
  })
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === 'Escape' && panel && !document.querySelector(':popover-open, dialog[open]')) closePanel()
    if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (!e.repeat && !locked && !dialog) save()
    }
  })
  useEffect(() => {
    const previous = history.scrollRestoration
    history.scrollRestoration = 'manual'
    window.addEventListener('popstate', onHistory)
    window.addEventListener('keydown', shortcut)
    return () => {
      history.scrollRestoration = previous
      window.removeEventListener('popstate', onHistory)
      window.removeEventListener('keydown', shortcut)
    }
  }, [])
  useEffect(() => {
    if (!panel) return
    const section = document.getElementById('reader-' + panel)
    const entry = section?.querySelector<HTMLElement>('[aria-current]') ?? section?.querySelector('a,button')
    if (entry instanceof HTMLElement) {
      entry.focus({ preventScroll: true })
      entry.scrollIntoView({ block: 'nearest' })
    }
    const desktop = matchMedia('(width > 62rem)')
    const reset = () => setPanel('')
    desktop.addEventListener('change', reset)
    return () => desktop.removeEventListener('change', reset)
  }, [panel])
  function closePanel() {
    setPanel('')
    if (panel) document.querySelector<HTMLButtonElement>(`[aria-controls="reader-${panel}"]`)?.focus({ preventScroll: true })
  }

  const connectSource = useCallback((input: SourceEditorHandle | null) => {
    sourceInput.current = input
    input?.focus()
  }, [])

  if (!page) return error
    ? <div className="reader-feedback" role="alert">{error}<a className="btn" href="/">返回知识库</a></div>
    : <ReaderSkeleton />

  const { book } = page
  const activeHeading = outline?.find(h => h.id === anchor)?.title
  const showSkeleton = loading?.slow || (!error && documents.length > 0 && (!article || !outline))

  function chapterLink(node: DocumentNode) {
    return {
      href: href(node),
      onClick(e: MouseEvent<HTMLAnchorElement>) {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        finishInput(() => void selectDocument(node.id))
      },
    }
  }

  function pushChapter(node: DocumentSummary) {
    const chapterIndex = (history.state?.chapterIndex ?? 0) + 1
    history.pushState({ chapterIndex, chapterId: node.id }, '', href(node))
    historyIndex.current = chapterIndex
  }

  async function selectDocument(id?: number, targetIndex?: number) {
    const attempt = ++navigation.current
    const restore = () => {
      // popstate 触发时 URL 已改变，保存或加载失败时回到原历史条目。
      if (targetIndex !== undefined) history.go(historyIndex.current - targetIndex)
    }
    closePanel()
    setLoading(undefined)
    if (busy || dialog) { restore(); return false }
    const target = documents.find(d => d.id === id)
    if (target && target.id === article?.id) {
      if (targetIndex !== undefined) historyIndex.current = targetIndex
      history.replaceState(history.state, '', href(target))
      return true
    }
    setError('')
    setOperation(undefined)
    let timer: number | undefined
    let slow = false
    try {
      if (!id || !target) throw new Error('这篇文档已不在当前手册中')
      setLoading({ id })
      if (!await flush()) {
        if (attempt === navigation.current) restore()
        return false
      }
      if (attempt !== navigation.current) return false
      // 和 md-editor 一致，快速切章时保留旧正文，避免闪烁。
      timer = window.setTimeout(() => {
        if (attempt !== navigation.current) return
        slow = true
        setLoading({ id, slow })
        window.scrollTo(0, 0)
      }, 600)
      const next = await getArticle(id, editing)
      if (attempt !== navigation.current) return false
      if (targetIndex === undefined) pushChapter(next)
      else historyIndex.current = targetIndex
      show(next, slow)
      return true
    } catch (e) {
      if (attempt === navigation.current) {
        if (!editing && target && (e as { status?: number }).status === 404) {
          // 打开目录后文档被隐藏，按当前链接重新获取只读目录。
          if (targetIndex === undefined) pushChapter(target)
          location.reload()
          return false
        }
        restore()
        setError((e as Error).message)
      }
      return false
    } finally {
      window.clearTimeout(timer)
      if (attempt === navigation.current) setLoading(undefined)
    }
  }

  async function changeMode(next: Mode) {
    closePanel()
    if (next === 'read' || mode === 'read') {
      setBusy(true)
      try {
        if (!await flush()) return
        const key = article ? String(article.id) : location.pathname.split('/')[3]
        const result = await loadManual(next !== 'read', key, article)
        setPage(result.manual)
        if (result.doc !== article) show(result.doc)
        setError(result.error)
        setOperation(undefined)
      } catch (e) {
        setError((e as Error).message)
        return
      } finally {
        setBusy(false)
      }
    }
    if (next === 'source') setSourceLoaded(true)
    else if (source && sourceChanged.current) {
      // defaultValue 只在初始化时读取。普通模式切换保留编辑器及其撤销记录。
      setVisualKey(n => n + 1)
      sourceChanged.current = false
    }
    setMode(next)
    try { localStorage.setItem(preference, String(next !== 'read')) } catch { /* 仍可在当前页切换 */ }
    return true
  }

  async function move(id: number, targetId: number, placement: DocumentPlacement) {
    if (busy || dialog || !editing) return
    const list = queue.current
    list.push({ id, targetId, placement })
    setMoves(list.slice())
    if (list.length > 1) return

    if (article) setError('')
    setOperation(undefined)
    let moveError: Operation | undefined
    while (list.length) {
      const { id, targetId, placement } = list[0]
      try {
        const result = await request<{ documents: DocumentSummary[] }>(`/api/documents/${id}/move`, 'PUT', { targetId, placement })
        setPage(prev => {
          if (!prev) return prev
          // 移动响应可能比刚刚完成的标题保存更早生成。
          const old = new Map(prev.documents.map(d => [d.id, d]))
          const documents = result.documents.map(d => {
            const latest = old.get(d.id)
            return latest && latest.version > d.version
              ? { ...d, title: latest.title, version: latest.version, updatedAt: latest.updatedAt } : d
          })
          return { book, documents }
        })
      } catch (e) {
        moveError = { state: 'error', message: (e as Error).message }
        setOperation(moveError)
      }
      list.shift()
      setMoves(list.slice())
    }
    setOperation(moveError ?? { state: 'saved', savedAt: Date.now() })
  }

  function pickFile(parentId: number | null) {
    if (moving || locked) return
    importParent.current = parentId
    importInput.current?.click()
  }

  async function create(parentId: number | null, file?: File) {
    if (moving || locked) return
    if (!editing && !await changeMode('write')) return
    closePanel()
    setBusy(true)
    if (article) setError('')
    setOperation(undefined)
    try {
      if (!await flush()) return
      setOperation({ state: 'saving', message: file ? '正在导入…' : '正在插入…' })
      let first: Article
      if (file) {
        const { readDocuments } = await import('../components/importDocuments')
        const imported = await readDocuments(file)
        const result = await request<{ documents: DocumentSummary[] }>('/api/documents/import', 'POST', {
          bookId: book.id, parentId, documents: imported,
        })
        setPage(prev => prev && { book, documents: [...prev.documents, ...result.documents] })
        first = { ...result.documents[0], content: imported[0].content }
        setOperation({ state: 'feedback', message: `已导入 ${result.documents.length} 篇文档` })
      } else {
        first = await request<Article>('/api/documents', 'POST', { title: untitled, content: '', bookId: book.id, parentId })
        setPage(prev => prev && { book, documents: [...prev.documents, first] })
        setOperation(undefined)
      }
      pushChapter(first)
      show(first)
      requestAnimationFrame(() => {
        if (!file) title.current?.select()
        document.querySelector('.reader-chapters [aria-current]')?.scrollIntoView({ block: 'nearest' })
      })
    } catch (e) {
      setOperation({ state: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  function ask(type: DocumentAction['type'], node: DocumentNode) {
    if (moving || locked) return
    setDialogError('')
    setDialog({ type, node })
  }

  async function confirmAction(slug: string) {
    if (!dialog || busy) return
    const { type, node } = dialog
    const url = `/api/documents/${node.id}`
    setBusy(true)
    setDialogError('')
    try {
      const subtree = new Set(flatten([node]).map(d => d.id))
      const selected = article && subtree.has(article.id)
      // 恢复上级也可能公开当前稿件，保存失败时不能发布旧正文。
      const restoring = type === 'visibility' && !node.visible
      if (selected && (type === 'delete' || restoring) && !await flush()) {
        closePanel()
        setDialog(undefined)
        return
      }
      if (type !== 'delete') {
        const body = type === 'slug' ? { slug } : { visible: !node.visible }
        const result = await request<DocumentSummary>(`${url}/${type}`, 'PUT', body)
        setPage(prev => prev && { book, documents: prev.documents.map(d =>
          d.id === node.id ? { ...d, slug: result.slug, visible: result.visible } : d) })
        setOperation({ state: 'feedback', message: type === 'slug' ? '链接已更新' : result.visible ? '已取消隐藏' : '文档已隐藏' })
        setDialog(undefined)
        return
      }
      await request(url + (node.children.length ? '?cascade=true' : ''), 'DELETE')
      setPage(prev => prev && { book, documents: prev.documents.filter(d => !subtree.has(d.id)) })
      setDialog(undefined)
      setOperation({ state: 'feedback', message: '已删除' })
      if (!selected) return
      closePanel()
      const parent = documents.find(d => d.id === node.parentId)
      const at = roots.findIndex(d => d.id === node.id)
      const next = parent ?? roots[at + 1] ?? roots[at - 1]
      history.replaceState({ chapterIndex: historyIndex.current, chapterId: next?.id }, '', next ? href(next) : base)
      show()
      if (next) {
        try { show(await getArticle(next.id, editing), true) }
        catch (e) { setError((e as Error).message) }
      }
    } catch (e) {
      const err = e as Error & { status?: number }
      if (type === 'delete' && err.status === 409) {
        setDialogError('子文档已变化，请刷新目录后重新确认。')
      } else setDialogError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function reload() {
    if (!article || !confirm('重新加载将丢弃本地未保存的修改。确定继续吗？')) return
    setBusy(true)
    getArticle(article.id, editing).then(doc => {
      setPage(prev => prev && withTitle(prev, doc))
      show(doc)
    }).catch(e => setError(e.message)).finally(() => setBusy(false))
  }

  function recordRich(editor: RichEditor) {
    if (mode !== 'write' || editor !== instance.current || editor.isDestroyed || !editor.isEditable || editor.view.composing) return
    const markdown = editor.getMarkdown()
    const { raw, rendered } = original.current
    const newline = raw.match(/\r\n?|\n/)?.[0] ?? '\n'
    update({ content: markdown === rendered ? raw : markdown.replace(/\r\n?|\n/g, newline) })
  }

  function jump(id: string | null) {
    closePanel()
    requestAnimationFrame(() => {
      if (instance.current && !instance.current.isDestroyed) scrollToAnchor(instance.current, id)
    })
  }

  let toolbarStatus = editing ? saveStatus : failure
  if (moving || operation?.state === 'saving') {
    toolbarStatus = { state: 'saving', mode: 'auto' }
  } else if (editing && operation?.state === 'saved' &&
    (!saveStatus || (saveStatus.state === 'saved' && operation.savedAt > saveStatus.savedAt))) {
    toolbarStatus = operation
  }

  return <main className="reader-shell" data-panel={panel} data-source={source || undefined}>
    <ReaderTools admin={admin} mode={mode} article={article} disabled={locked || moving} status={toolbarStatus}
      error={failure?.message ?? (operation?.state === 'error' ? operation.message : undefined)}
      feedback={operation?.state === 'feedback' || operation?.state === 'saving' ? operation.message : ''}
      onMode={next => finishInput(() => void changeMode(next))} onSave={save} onImport={() => pickFile(null)} />
    {editing && <input hidden ref={importInput} type="file" accept=".md,.markdown,.zip" onChange={e => {
      const file = e.currentTarget.files?.[0]
      e.currentTarget.value = ''
      if (file) finishInput(() => void create(importParent.current, file))
    }} />}
    <nav className="reader-mobile" aria-label="移动端导航">
      <button aria-controls="reader-chapters" aria-expanded={panel === 'chapters'}
        onClick={() => setPanel(panel === 'chapters' ? '' : 'chapters')}>
        <LuMenu />菜单
      </button>
      {article && !source && <button aria-controls="reader-outline" aria-expanded={panel === 'outline'}
        aria-label={activeHeading ? '本文目录，当前章节 ' + activeHeading : '本文目录'}
        onClick={() => setPanel(panel === 'outline' ? '' : 'outline')}>
        <span>{activeHeading || '目录'}</span><OutlineProgress /><LuChevronDown />
      </button>}
    </nav>
    {panel && <button className="reader-backdrop" aria-label="关闭导航" tabIndex={-1} onClick={closePanel} />}
    <aside className="reader-chapters" id="reader-chapters">
      <div className="reader-book">
        <img src={book.cover || '/covers/sea.svg'} alt="" />
        <strong>{book.title}</strong>
        {editing && <button className="icon-btn" title="新建文档" aria-label="新建文档" disabled={locked || moving}
          onClick={() => finishInput(() => void create(null))}><LuFilePlus2 /></button>}
      </div>
      <DocumentSidebar nodes={roots} selectedId={loading?.id ?? article?.id} editable={editing} disabled={locked} moving={moving}
        href={href} onSelect={id => finishInput(() => void selectDocument(id))}
        onInsertChild={id => finishInput(() => void create(id))} onImportChild={pickFile}
        onRequestDelete={node => ask('delete', node)} onRequestSlugChange={node => ask('slug', node)}
        onRequestVisibilityChange={node => ask('visibility', node)}
        onMove={move} />
    </aside>

    <article className="reader-paper" data-md-editor-layout={editing ? 'editable' : 'readonly'} aria-busy={locked || showSkeleton} inert={!!panel}>
      {showSkeleton && <DocumentSkeleton />}
      {!article && error && <div className="reader-feedback" role="alert">
        <LuEyeOff size={34} /><h1>{error}</h1>
        <p>你可以稍后再试，或返回手册查看其他文档。</p>
        <a className="btn" href={base}>返回手册</a>
      </div>}
      {!article && !error && !documents.length && <div className="reader-feedback">
        <LuBookOpen size={34} /><h1>{book.title}</h1>
        <p>{book.description}</p>{editing ? '这本手册还没有文档' : '这本手册暂无可见文档'}
        {admin && <button className="btn primary" disabled={locked} onClick={() => void create(null)}>
          <LuFilePlus2 />{editing ? '新建第一篇文档' : '新建文档'}
        </button>}
      </div>}
      {article && error && <div className="reader-error" role="alert">{error}</div>}
      {failure && <div className="reader-error" role="alert">
        {failure.message}
        {failure.needsRefresh
          ? <button disabled={locked} onClick={reload}>重新加载服务器版本</button>
          : <button disabled={locked || saving} onClick={save}>重试保存</button>}
      </div>}
      {article && <>
        <div key={revision} className="reader-document" data-pending={showSkeleton || undefined} inert={locked || showSkeleton}>
          {editing ? <textarea className="reader-title" aria-label="文档标题" rows={1} maxLength={180}
            ref={title} placeholder="请输入标题" value={article.title}
            onCompositionStart={compositionStart} onCompositionEnd={compositionEnd}
            onChange={e => update({ title: e.currentTarget.value.replace(/[\r\n]/g, '') })}
            onBlur={e => update({ title: e.currentTarget.value.trim() })}
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || composing.current) return
              e.preventDefault()
              if (source) sourceInput.current?.focus()
              else instance.current?.commands.focus('start')
            }} /> : <>
            <h1 className="reader-title">{name}</h1>
            <div className="reader-meta">
              <LuClock3 />更新于 {new Date(article.updatedAt).toLocaleDateString('zh-CN')}
              <span>{article.content.replace(/\s/g, '').length} 字</span>
            </div>
          </>}
          <div className="reader-body" hidden={source} data-empty={editing && !article.content}
            onCompositionStart={compositionStart} onCompositionEnd={() => {
              const editor = instance.current
              queueMicrotask(() => { if (editor) recordRich(editor); compositionEnd() })
            }}>
            <Editor key={visualKey} theme={appearance} defaultValue={article.content} editable={mode === 'write'} scrollMode="page"
              onUpload={admin && mode === 'write' ? (file, signal) => uploadFile(article.id, file, signal) : undefined}
              onCreate={({ editor }) => {
                instance.current = editor
                editor.view.dom.setAttribute('aria-label', '文档正文')
                original.current = { raw: article.content, rendered: editor.getMarkdown() }
              }}
              onUpdate={({ editor }) => recordRich(editor)}
              onOutlineChange={setOutline} onActiveAnchorChange={setAnchor} />
          </div>
          {(source || sourceLoaded) && <Suspense fallback={<div role="status">正在载入源码编辑器…</div>}>
            <SourceEditor appearance={appearance} ref={source ? connectSource : undefined} markdown={article.content}
              hidden={!source} readOnly={!source} onCompositionStart={compositionStart} onCompositionEnd={compositionEnd}
              onChange={read => { sourceChanged.current = true; update({ content: read() }) }} />
          </Suspense>}
        </div>
        {!showSkeleton && documents.length > 1 && <nav className="reader-nearby" aria-label="翻页">
          {index > 0 && <a rel="prev" {...chapterLink(documents[index - 1])}><span><LuArrowLeft />上一篇</span>{documents[index - 1].title}</a>}
          {documents[index + 1] && <a rel="next" {...chapterLink(documents[index + 1])}><span>下一篇<LuArrowRight /></span>{documents[index + 1].title}</a>}
        </nav>}
      </>}
    </article>
    {(article || showSkeleton) && !source && <ReaderOutline items={article ? outline : undefined}
      activeId={anchor} mobileOpen={panel === 'outline'} jump={loading || showSkeleton ? undefined : jump} />}
    {dialog && <DocumentDialog action={dialog} base={base} busy={busy} error={dialogError}
      onCancel={() => setDialog(undefined)} onConfirm={confirmAction} />}
  </main>
}
