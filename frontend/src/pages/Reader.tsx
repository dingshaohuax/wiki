import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import { Link, useBlocker, useLocation, useNavigate, useParams } from 'react-router'
import Editor, { EditorDialog, scrollToAnchor, type EditorOutlineItem, type EditorTheme } from '@dingshaohuax/md-editor'
import {
  LuArrowLeft, LuArrowRight, LuBookOpen, LuChevronDown, LuClock3,
  LuEyeOff, LuFilePlus2, LuMenu, LuThumbsUp,
} from 'react-icons/lu'
import { permissionOf, request, type Access, type Article, type Book, type DocumentNode, type DocumentPlacement, type DocumentSummary, type Permission, type Session } from '../api/wiki'
import { uploadFile } from '../api/upload'
import DocumentDialog, { type DocumentAction } from '../components/DocumentDialog'
import { BookPermissionButton, PermissionDialog, UnlockForm } from '../components/Permission'
import ImageCopyDialog, { type ImageConfirmation } from '../components/ImageCopyDialog'
import { enableImageCopy, existingRichImages, resolveImages, richImagePaste, type ImageEdit } from '../components/imageCopy'
import Comments from '../components/Comments'
import DocumentSidebar from '../components/DocumentSidebar'
import { chapterPath, documentTree, findChapter, flatten, type Move } from './documentTree'
import { finishReaderBoot, syncDocumentPage, takeInitialDocument, waitForPreviews } from './documentPage'
import ReaderTools, { type Mode } from '../components/ReaderTools'
import type { SourceEditorHandle } from '../components/source'
import useDocument, { untitled } from './useDocument'
import ReaderOutline, { OutlineProgress } from '../components/ReaderOutline'
import ReaderSkeleton, { DocumentSkeleton } from '../components/ReaderSkeleton'

const SourceEditor = lazy(() => import('../components/source'))
const preference = 'wiki:editable'
const unavailable = '这篇文档暂不可见'
type Manual = { book: Book; documents: DocumentSummary[]; locked?: boolean }
type PermissionAction = { type: 'permission'; node?: DocumentNode }
type Operation = { state: 'saving' | 'error' | 'feedback'; message: string } | { state: 'saved'; savedAt: number }
type RichEditor = Parameters<typeof scrollToAnchor>[0]
type RichSnapshot = { raw: string; rendered: string }

function getArticle(id: number, editing: boolean) {
  return request<Article>(`/api/documents/${id}${editing ? '' : '?readonly=true'}`)
}

function inheritedHint(book: Book, documents: DocumentSummary[], node: DocumentNode) {
  const parents = chapterPath(documents, node).slice(0, -1)
  if (!book.visible) return '手册已隐藏，读者暂时无法访问本文。'
  if (parents.some(d => !d.visible)) return '上级文档已隐藏，读者暂时无法访问本文。'
  const scopes = [book.passwordProtected && '手册', parents.some(d => d.passwordProtected) && '上级文档'].filter(Boolean)
  if (scopes.length) return '读者还需先解锁' + scopes.join('和') + '。'
}

function withTitle(manual: Manual, { id, title, updatedAt, version }: Article) {
  const documents = manual.documents.map(d => d.id === id ? { ...d, title, updatedAt, version } : d)
  return { ...manual, documents }
}

type ReaderProps = { path: string; appearance: EditorTheme }

// 编辑器模块和会话并行加载，确认读写权限后再请求目录。
export default function Reader({ session, ...props }: ReaderProps & { session?: Session }) {
  return session ? <BookReader {...props} session={session} /> : <ReaderSkeleton />
}

function BookReader({ path, appearance, session }: ReaderProps & { session: Session }) {
  const { admin, artalkServer } = session
  const location = useLocation()
  const navigate = useNavigate()
  const { docKey } = useParams()
  const from = location.state?.from
  const [page, setPage] = useState<Manual>()
  const [error, setError] = useState('')
  const [mode, setMode] = useState<Mode>(() => {
    if (artalkServer && new URLSearchParams(location.search).has('atk_comment')) return 'read'
    try { if (admin && localStorage.getItem(preference) === 'true') return 'write' } catch { /* 可禁用本地存储 */ }
    return 'read'
  })
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<DocumentAction | PermissionAction | 'reload'>()
  const [imageConfirmation, setImageConfirmation] = useState<ImageConfirmation>()
  const [referenceImages, setReferenceImages] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [operation, setOperation] = useState<Operation>()
  const [moves, setMoves] = useState<Move[]>([])
  const queue = useRef<Move[]>([])
  const importInput = useRef<HTMLInputElement>(null)
  const importParent = useRef<number | null>(null)
  const [outline, setOutline] = useState<EditorOutlineItem[]>()
  const [previewBody, setPreviewBody] = useState<HTMLElement>()
  const [anchor, setAnchor] = useState<string | null>(null)
  const [panel, setPanel] = useState('')
  const [loading, setLoading] = useState<{ id?: number; slow?: boolean }>()
  const prepared = useRef<Article | null>(null)
  const inserted = useRef<{ id: number; focusTitle: boolean } | null>(null)
  const title = useRef<HTMLTextAreaElement>(null)
  const voteButton = useRef<HTMLButtonElement>(null)
  const instance = useRef<RichEditor | null>(null)
  const original = useRef<RichSnapshot & { converted?: RichSnapshot }>({ raw: '', rendered: '' })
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
  const routeKey = location.state?.chapterId ? String(location.state.chapterId) : docKey
  const selected = article ? current : findChapter(documents, routeKey)
  const pathToChapter = chapterPath(documents, selected)
  const passwordTarget = page?.locked ? page.book : pathToChapter.find(d => d.locked)
  const moving = moves.length > 0
  const href = (node: DocumentSummary) => base + '/' + encodeURIComponent(node.slug || node.id)
  const chapterLink = (node: DocumentNode) => ({ to: href(node), state: { from, chapterId: node.id } })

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
    setReferenceImages(false)
    setPreviewBody(undefined)
    setRevision(n => n + 1)
    setSourceLoaded(source)
    sourceChanged.current = false
    setOutline(waitForEditor ? undefined : [])
    setAnchor(null)
    setError('')
    if (!document.getElementById('initial-article')) window.scrollTo(0, 0)
  }

  async function loadManual(editing: boolean, key?: string, existing?: Article) {
    const manual = await request<Manual>(`/api/books/${encodeURIComponent(path)}${editing ? '' : '?readonly=true'}`)
    const chapter = findChapter(flatten(documentTree(manual.documents)), key)
    if (manual.locked || chapterPath(manual.documents, chapter).some(d => d.locked)) {
      return { manual, doc: undefined, error: '' }
    }
    // 切换读写时，目录仍包含当前文档就保留编辑器和撤销记录。
    const cached = chapter && (chapter.id === existing?.id ? existing : takeInitialDocument(chapter))
    const doc = chapter && (cached ?? await getArticle(chapter.id, editing))
    return { manual, doc, error: key && !doc ? unavailable : '' }
  }

  // 切章成功后才提交路由。浏览器前进、后退也要等正文保存成功。
  const blocker = useBlocker(({ historyAction, nextLocation }) => {
    if (historyAction === 'REPLACE' || !page) return false
    if (historyAction === 'PUSH' && inserted.current && inserted.current.id === nextLocation.state?.chapterId) return false
    return busy || !!dialog || moving || dirty || saving || composing.current ||
      nextLocation.pathname.startsWith(base + '/')
  })

  const prepareNavigation = useEffectEvent(() => {
    if (blocker.state === 'unblocked') return setLoading(undefined)
    if (blocker.state !== 'blocked') return
    if (busy || dialog || moving) return blocker.reset()
    const next = blocker.location
    const id = next.pathname.startsWith(base + '/') ? next.state?.chapterId : undefined
    let active = true
    let timer: number | undefined
    closePanel()
    setOperation(undefined)
    setLoading({ id })
    async function prepare() {
      if (!await flush() || !active) return false
      const target = documents.find(d => d.id === id)
      if (!target || id === article?.id || chapterPath(documents, target).some(d => d.locked)) return true
      // 和 md-editor 一致，快速切章时保留旧正文，避免闪烁。
      timer = window.setTimeout(() => {
        setLoading({ id, slow: true })
        window.scrollTo(0, 0)
      }, 600)
      const doc = await getArticle(id, editing)
      if (active) prepared.current = doc
      return true
    }
    finishInput(() => {
      prepare().then(ok => {
        if (!active) return
        if (ok) blocker.proceed()
        else blocker.reset()
      }).catch(e => {
        if (!active) return
        // 只读目录中的文档可能刚被隐藏或设了密码，切到目标链接后重新获取目录。
        if (!editing && (e.status === 404 || e.status === 403)) blocker.proceed()
        else {
          blocker.reset()
          setError(e.message)
        }
      })
    })
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  })
  useEffect(() => prepareNavigation(), [blocker])

  const openRoute = useEffectEvent(() => {
    const id = location.state?.chapterId
    const next = prepared.current
    prepared.current = null
    if (next && next.id === id) {
      if (document.getElementById('initial-article')) syncDocumentPage()
      show(next, loading?.slow)
      return
    }
    if (page && id && id === article?.id) {
      closePanel()
      return
    }
    if (page && editing && id && !documents.some(d => d.id === id)) {
      // 删除后浏览器里仍可能留有旧地址，让该条目指向现在的文档。
      replaceChapter(current)
      return
    }
    // 直达、返回手册或可见性变化时，重新读取目录，避免在新地址下展示旧正文。
    setPage(undefined)
    setError('')
    setDialogError('')
    open()
    let active = true
    loadManual(editing, routeKey).then(({ manual, doc, error }) => {
      if (!active) return
      setPage(manual)
      show(doc, true)
      setError(error)
    }).catch(e => {
      if (!active) return
      // 网络故障时仍可阅读已返回的公开正文。权限或可见性变化时不能保留旧快照。
      if ((!e.status || e.status >= 500) && document.getElementById('initial-article')) finishReaderBoot()
      else syncDocumentPage()
      setError(docKey && e.status === 404 ? unavailable : e.message)
    })
    return () => { active = false }
  })
  useEffect(() => openRoute(), [location.key])
  useEffect(() => {
    if (!inserted.current || inserted.current.id !== article?.id) return
    if (inserted.current.focusTitle) title.current?.select()
    document.querySelector('.reader-chapters [aria-current]')?.scrollIntoView({ block: 'nearest' })
    inserted.current = null
  }, [article?.id])

  function replaceChapter(node?: DocumentSummary) {
    const target = node ? href(node) : base
    if (location.pathname === target && location.state?.chapterId === node?.id) return
    void navigate(target + location.search + location.hash, {
      replace: true, preventScrollReset: true, state: { from, chapterId: node?.id },
    })
  }

  // 历史条目保留稳定的 ID，改过 Slug 后也能返回原文。
  useEffect(() => {
    if (current) replaceChapter(current)
  }, [current?.id, current?.slug])

  useEffect(() => {
    if (page) document.title = [article && name, page.book.title, '知屿 Wiki'].filter(Boolean).join(' · ')
  }, [name, article?.id, page?.book.title])

  useLayoutEffect(() => {
    if (previewBody) return waitForPreviews(previewBody, () => setPreviewBody(undefined))
  }, [previewBody])
  const publicPath = !editing && current && page && permissionOf(page.book) === 'public' &&
    pathToChapter.every(d => permissionOf(d) === 'public') ? href(current) : undefined
  const waitingForEditor = !outline || !!previewBody
  const ready = !!page && (!!error || !article || !waitingForEditor)
  useLayoutEffect(() => {
    if (ready) syncDocumentPage(publicPath, name)
  }, [ready, publicPath, outline, name])
  useLayoutEffect(() => () => syncDocumentPage(), [])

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

  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === 'Escape' && panel && !document.querySelector(':popover-open, dialog[open]')) closePanel()
    if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (!e.repeat && !locked && !dialog) save()
    }
  })
  useEffect(() => {
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  useEffect(() => {
    if (!panel) return
    const section = document.getElementById('reader-' + panel)
    const entry = section?.querySelector<HTMLElement>('[aria-current]') ?? section?.querySelector('a,button')
    if (entry instanceof HTMLElement) {
      entry.focus({ preventScroll: true })
      entry.scrollIntoView({ block: 'nearest' })
    }
    const desktop = matchMedia(panel === 'outline' ? '(width > 72rem)' : '(width >= 60rem)')
    const reset = () => setPanel('')
    desktop.addEventListener('change', reset)
    return () => desktop.removeEventListener('change', reset)
  }, [panel])
  function closePanel() {
    setPanel('')
    if (panel) {
      const triggers = document.querySelectorAll<HTMLButtonElement>(`[aria-controls="reader-${panel}"]`)
      Array.from(triggers).find(button => button.offsetWidth)?.focus({ preventScroll: true })
    }
  }
  function toggleOutline() {
    setPanel(panel === 'outline' ? '' : 'outline')
  }

  const connectSource = useCallback((input: SourceEditorHandle | null) => {
    sourceInput.current = input
    input?.focus()
  }, [])

  if (!page) return error
    ? <div className="reader-feedback" role="alert">{error}<Link className="btn" to={from ?? '/recent'}>返回知识库</Link></div>
    : <ReaderSkeleton />

  const { book } = page
  const activeHeading = outline?.find(h => h.id === anchor)?.title
  const showSkeleton = loading?.slow || (!passwordTarget && !error && documents.length > 0 && (!article || waitingForEditor))
  // 读写切换会复用正文，评论和点赞以刚加载的只读目录为准。
  const commentsServer = publicPath && !showSkeleton ? artalkServer : undefined

  async function unlock(password: string) {
    if (!passwordTarget || busy) return
    setBusy(true)
    setDialogError('')
    try {
      const scope = passwordTarget === book ? 'books' : 'documents'
      await request(`/api/${scope}/${passwordTarget.id}/unlock`, 'POST', { password })
      // 重新核对整条路径，下一级可能也设置了密码。保留直达链接和锚点。
      void navigate(location.pathname + location.search + location.hash, { replace: true, state: location.state })
    } catch (e) {
      setDialogError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function changeMode(next: Mode) {
    closePanel()
    if (next === 'read' || mode === 'read') {
      setBusy(true)
      try {
        if (!await flush()) return
        const key = article ? String(article.id) : docKey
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
      prepared.current = first
      inserted.current = { id: first.id, focusTitle: !file }
      void navigate(href(first), { state: { from, chapterId: first.id } })
    } catch (e) {
      setOperation({ state: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  function ask(action: DocumentAction | PermissionAction) {
    if (moving || locked) return
    setDialogError('')
    setDialog(action)
  }

  async function savePermission(permission: Permission, password?: string) {
    if (!dialog || dialog === 'reload' || dialog.type !== 'permission' || busy) return
    const { node } = dialog
    setBusy(true)
    setDialogError('')
    try {
      // 放宽上级权限前先保存当前稿件，防止公开旧正文。隐藏不需要等保存。
      if (permission !== 'hidden' && (!node || pathToChapter.some(d => d.id === node.id)) && !await flush()) {
        closePanel()
        setDialog(undefined)
        return
      }
      const target = node ? 'documents/' + node.id : 'books/' + book.id
      const access = await request<Access>(`/api/${target}/permission`, 'PUT', { permission, password })
      setPage(prev => prev && (node
        ? { ...prev, documents: prev.documents.map(d => d.id === node.id ? { ...d, ...access } : d) }
        : { ...prev, book: { ...prev.book, ...access } }))
      setOperation({ state: 'feedback', message: node ? '文档权限已更新' : '手册权限已更新' })
      setDialog(undefined)
    } catch (e) {
      setDialogError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function confirmAction(slug: string) {
    if (!dialog || dialog === 'reload' || dialog.type === 'permission' || busy) return
    const { type, node } = dialog
    const url = `/api/documents/${node.id}`
    setBusy(true)
    setDialogError('')
    try {
      if (type === 'slug') {
        const result = await request<DocumentSummary>(url + '/slug', 'PUT', { slug })
        setPage(prev => prev && { book, documents: prev.documents.map(d =>
          d.id === node.id ? { ...d, slug: result.slug } : d) })
        setOperation({ state: 'feedback', message: '链接已更新' })
        setDialog(undefined)
        return
      }
      const subtree = new Set(flatten([node]).map(d => d.id))
      const selected = article && subtree.has(article.id)
      if (selected && !await flush()) {
        closePanel()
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
      replaceChapter(next)
      show()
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
    setDialog(undefined)
    if (!article) return
    setBusy(true)
    getArticle(article.id, editing).then(doc => {
      setPage(prev => prev && withTitle(prev, doc))
      show(doc)
    }).catch(e => setError(e.message)).finally(() => setBusy(false))
  }

  function recordRich(editor: RichEditor) {
    if (mode !== 'write' || editor !== instance.current || editor.isDestroyed || !editor.isEditable || editor.view.composing) return
    const markdown = editor.getMarkdown()
    // 撤销和重做整篇转换时也保留编辑器无法往返渲染的原始 Markdown。
    const { converted } = original.current
    const { raw, rendered } = converted?.rendered === markdown ? converted : original.current
    const newline = raw.match(/\r\n?|\n/)?.[0] ?? '\n'
    update({ content: markdown === rendered ? raw : markdown.replace(/\r\n?|\n/g, newline) })
  }

  function focusEditor() {
    requestAnimationFrame(() => {
      if (source) sourceInput.current?.focus()
      else if (instance.current && !instance.current.isDestroyed) instance.current.view.focus()
    })
  }

  async function copyImages(id: number, edit: ImageEdit, convert: boolean) {
    function finish(urls?: ReadonlyMap<string, string>, message?: string) {
      setImageConfirmation(undefined)
      setBusy(false)
      if (urls && !edit.apply(urls)) {
        setOperation({ state: 'error', message: '正文已变化，请重新操作。' })
      } else if (message) setOperation({ state: 'feedback', message })
      focusEditor()
    }
    if (!convert && referenceImages) return finish(new Map())
    setBusy(true)
    setOperation(undefined)
    let result: Awaited<ReturnType<typeof resolveImages>>
    const timer = window.setTimeout(() => setOperation({ state: 'feedback', message: '正在核对图片来源…' }), 500)
    try {
      result = await resolveImages(id, edit.sources, documents)
    } catch {
      return convert ? finish(undefined, '暂时无法核实图片来源，请稍后重试。')
        : finish(new Map(), '暂时无法核实图片来源，已保留原引用。')
    } finally {
      window.clearTimeout(timer)
    }
    setOperation(undefined)
    const { replacements, requiresConfirmation, ...details } = result
    if (convert && !replacements.size) return finish(undefined, details.notice || '没有可转换的图片。')
    if (convert || requiresConfirmation) {
      setImageConfirmation({
        count: replacements.size, ...details, convert,
        finish: choice => finish(choice === 'copy' ? replacements : choice === 'reference' ? new Map() : undefined),
      })
    } else finish(replacements, details.notice)
  }

  function pasteImages(event: ClipboardEvent) {
    if (!article || !editing || locked || composing.current) return
    const editor = instance.current
    const edit = source ? sourceInput.current?.imageEdit(article.id, event.nativeEvent)
      : editor?.isEditable && editor.view.dom.contains(event.target as Node)
        ? richImagePaste(editor, article.id, event.clipboardData) : undefined
    if (!edit?.sources.length) return
    event.preventDefault()
    event.stopPropagation()
    void copyImages(article.id, edit, false)
  }

  function convertImages() {
    if (!article || !editing || locked) return
    const editor = instance.current
    const edit = source ? sourceInput.current?.imageEdit(article.id)
      : editor && existingRichImages(editor, article, raw => {
        original.current.converted = { raw, rendered: editor.getMarkdown() }
        update({ content: raw })
      })
    if (!edit?.sources.length) return setOperation({ state: 'feedback', message: '本文没有引用其他文档的图片。' })
    void copyImages(article.id, edit, true)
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

  if (page.locked) return <main className="reader-feedback">
    <UnlockForm scope="book" title={book.title} busy={busy} error={dialogError} onUnlock={unlock} />
    <Link className="back-link" to={from ?? '/books'}>返回知识库</Link>
  </main>

  return <main className="reader-shell" data-panel={panel} data-source={source || undefined}>
    <ReaderTools admin={admin} mode={mode} article={article} disabled={locked || moving || showSkeleton} status={toolbarStatus}
      referenceImages={referenceImages} onReferenceImages={value => { setReferenceImages(value); focusEditor() }}
      onConvertImages={() => finishInput(convertImages)}
      outlineOpen={panel === 'outline'} onToggleOutline={toggleOutline}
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
        onClick={toggleOutline}>
        <span>{activeHeading || '目录'}</span><OutlineProgress /><LuChevronDown />
      </button>}
    </nav>
    {panel && <button className="reader-backdrop" aria-label="关闭导航" tabIndex={-1} onClick={closePanel} />}
    <aside className="reader-chapters" id="reader-chapters" inert={panel === 'outline'}>
      <div className="reader-book">
        <img src={book.cover || '/covers/sea.svg'} alt="" />
        <strong>{book.title}</strong>
        {editing && <BookPermissionButton permission={permissionOf(book)} disabled={locked || moving}
          onClick={() => ask({ type: 'permission' })} />}
        {editing && <button className="icon-btn" title="新建文档" aria-label="新建文档" disabled={locked || moving}
          onClick={() => finishInput(() => void create(null))}><LuFilePlus2 /></button>}
      </div>
      <DocumentSidebar nodes={roots} selectedId={loading?.id ?? selected?.id} editable={editing} disabled={locked} moving={moving}
        chapterLink={chapterLink}
        onInsertChild={id => finishInput(() => void create(id))} onImportChild={pickFile}
        onRequestDelete={node => ask({ type: 'delete', node })} onRequestSlugChange={node => ask({ type: 'slug', node })}
        onRequestPermission={node => ask({ type: 'permission', node })}
        onMove={move} />
    </aside>

    <article className="reader-paper" data-md-editor-layout={editing ? 'editable' : 'readonly'} aria-busy={locked || showSkeleton} inert={!!panel}>
      {showSkeleton && <DocumentSkeleton />}
      {passwordTarget && !showSkeleton && <div className="reader-feedback">
        <UnlockForm key={passwordTarget.id} scope="document" title={passwordTarget.title} busy={busy} error={dialogError} onUnlock={unlock} />
      </div>}
      {!article && error && <div className="reader-feedback" role="alert">
        <LuEyeOff size={34} /><h1>{error}</h1>
        <p>你可以稍后再试，或返回手册查看其他文档。</p>
        <Link className="btn" to={base} state={{ from }}>返回手册</Link>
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
          ? <button disabled={locked} onClick={() => setDialog('reload')}>重新加载服务器版本</button>
          : <button disabled={locked || saving} onClick={save}>重试保存</button>}
      </div>}
      {article && <>
        <div key={revision} className="reader-document" data-pending={showSkeleton || undefined} inert={locked || showSkeleton}
          onPasteCapture={pasteImages}>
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
              {commentsServer && <button ref={voteButton} type="button" className="artalk-page-vote-up" hidden>
                <LuThumbsUp aria-hidden="true" />
                <span className="like">点赞</span><span className="liked">已赞</span>
                <span className="artalk-page-vote-up-count" aria-live="polite" />
              </button>}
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
                if (editor.isDestroyed || !editor.view.dom.isConnected) return
                instance.current = editor
                enableImageCopy(editor)
                if (document.getElementById('initial-article')) setPreviewBody(editor.view.dom)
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
          {index > 0 && <Link rel="prev" {...chapterLink(documents[index - 1])}><span><LuArrowLeft />上一篇</span>{documents[index - 1].title}</Link>}
          {documents[index + 1] && <Link rel="next" {...chapterLink(documents[index + 1])}><span>下一篇<LuArrowRight /></span>{documents[index + 1].title}</Link>}
        </nav>}
        {commentsServer && <Comments key={`comments-${article.id}`} server={commentsServer} dark={appearance === 'dark'}
          article={article} voteButton={voteButton} canManage={session.commentAdmin} />}
      </>}
    </article>
    {(article || showSkeleton) && !source && <ReaderOutline items={article && !previewBody ? outline : undefined}
      activeId={anchor} mobileOpen={panel === 'outline'} jump={loading || showSkeleton ? undefined : jump} />}
    {imageConfirmation && <ImageCopyDialog {...imageConfirmation} />}
    {dialog === 'reload' ? <EditorDialog form className="chapter-dialog" title="重新加载服务器版本"
      confirmLabel="重新加载" onConfirm={reload} onDismiss={() => setDialog(undefined)}>
      <p>重新加载将丢弃本地未保存的修改。确定继续吗？</p>
    </EditorDialog> : dialog?.type === 'permission' ? <PermissionDialog
      scope={dialog.node ? 'document' : 'book'} title={dialog.node?.title ?? book.title}
      permission={permissionOf(dialog.node ?? book)} nested={!!dialog.node?.children.length}
      inherited={dialog.node && inheritedHint(book, documents, dialog.node)}
      busy={busy} error={dialogError} onCancel={() => setDialog(undefined)} onConfirm={savePermission} />
    : dialog && <DocumentDialog action={dialog} base={base} busy={busy} error={dialogError}
      onCancel={() => setDialog(undefined)} onConfirm={confirmAction} />}
  </main>
}
