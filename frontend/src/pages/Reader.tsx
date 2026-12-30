import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import { Link, useBlocker, useLocation, useNavigate, useParams } from 'react-router'
import { EditorDialog, insertCustomBlock, type EditorTheme } from '@dingshaohuax/md-editor'
import {
  LuArrowLeft, LuArrowRight, LuBookOpen, LuChevronDown, LuEllipsis, LuEyeOff, LuFilePlus2, LuFiles,
  LuFolder, LuFolderInput, LuListPlus, LuPlus, LuTrash2,
} from 'react-icons/lu'
import { bookEndpoint, commentConfig, getLibrary, permissionOf, profileBooksURL, request, type Access, type Article, type Book, type BookSection, type DocumentNode, type DocumentSummary, type Permission, type Session } from '../api/wiki'
import { loadBlocks, secretBlock } from '../api/blocks'
import { DocumentEditor } from '../components/DocumentBlock'
import { bookURL, documentURL } from '../api/paths'
import { isSvgCover, uploadFile } from '../api/upload'
import useAssetAction from '../components/useAssetAction'
import { renderUploadError } from '../components/StorageNotice'
import { replaceAssetLink } from '../components/documentLinks'
import { duplicateContent } from '../components/duplicateDocument'
import DocumentDialog, { type DocumentAction } from '../components/DocumentDialog'
import PlacementDialog from '../components/PlacementDialog'
import SectionDialog, { type SectionAction } from '../components/SectionDialog'
import { BookPermissionButton, DocumentPermissionButton, PermissionDialog, UnlockForm } from '../components/Permission'
import AssetCopyDialog, { type AssetConfirmation } from '../components/AssetCopyDialog'
import { findDocumentAssets } from '../components/pastedAssets'
import { existingRichAssets, resolveAssets, resolvePastedAssets, richAssetPaste, type AssetEdit } from '../components/assetCopy'
import Comments from '../components/Comments'
import DocumentSidebar from '../components/DocumentSidebar'
import SidebarEditor from '../components/DocumentSidebar/Editor'
import { articleForExport, chapterPath, documentTree, findChapter, flatten, rootDocuments, type Move, type Placement } from './documentTree'
import { finishReaderBoot, syncDocumentPage, takeInitialDocument } from './documentPage'
import ReaderTools, { type Mode } from '../components/ReaderTools'
import type { SourceEditorHandle } from '../components/source'
import useDocument, { untitled } from './useDocument'
import ReaderOutline from '../components/ReaderOutline'
import { ReaderMeta, MobileChapters, MobileOutline, useReaderNavigation, type RichEditor } from './readerNavigation'
import ReaderSkeleton, { DocumentSkeleton } from '../components/ReaderSkeleton'
import { useSite } from '../components/Site'

const SourceEditor = lazy(() => import('../components/source'))
const unavailable = '这篇文档暂不可见'
type Directory = { documents: DocumentSummary[]; sections: BookSection[] }
type Manual = Directory & { book?: Book; categoryName?: string; canEdit: boolean; locked?: boolean }
type PermissionAction = { type: 'permission'; target: DocumentNode | Book }
type Action = DocumentAction | PermissionAction | SectionAction | { type: 'placement'; node: DocumentNode }
type Operation = { state: 'saving' | 'error' | 'feedback'; message: string } | { state: 'saved'; savedAt: number }
type RichSnapshot = { raw: string; rendered: string }

async function getArticle(chapter: DocumentSummary, editing: boolean) {
  const doc = await request<Article>(`/api/documents/${chapter.id}${editing ? '' : '?readonly=true'}`)
  if (doc.bookId !== chapter.bookId || doc.parentId !== chapter.parentId || permissionOf(doc) !== permissionOf(chapter)) {
    throw Object.assign(new Error('文档位置或权限已变化，请刷新后重试。'), { status: 409 })
  }
  return loadBlocks(doc)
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

type ReaderProps = { username: string; appearance: EditorTheme; categoryName?: string } &
  ({ path: string; standalone?: undefined } | { path?: undefined; standalone: Article })

// 编辑器模块和会话并行加载，确认读写权限后再请求目录。
export default function Reader({ session, ...props }: ReaderProps & { session?: Session }) {
  return session ? <DocumentReader {...props} session={session} /> : <ReaderSkeleton standalone={!!props.standalone} />
}

function DocumentReader({ username, path, standalone, categoryName: initialCategory, appearance, session }: ReaderProps & { session: Session }) {
  const preference = 'wiki:editable:' + session.userId
  const comments = commentConfig(session)
  const { titleSuffix } = useSite()
  const location = useLocation()
  const navigate = useNavigate()
  const { docKey } = useParams()
  const from = location.state?.from ?? (standalone ? profileBooksURL(username) : '/' + encodeURIComponent(username))
  const [page, setPage] = useState<Manual>()
  const [error, setError] = useState('')
  const [preferredMode, setMode] = useState<Mode>(() => {
    if (standalone) return new URLSearchParams(location.search).get('edit') === '1' ? 'write' : 'read'
    if (location.state?.edit && session.username === username) return 'write'
    if (comments && new URLSearchParams(location.search).has('atk_comment')) return 'read'
    try { if (session.userId && localStorage.getItem(preference) === 'true') return 'write' } catch { /* 可禁用本地存储 */ }
    return 'read'
  })
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<Action | 'reload'>()
  const [assetConfirmation, setAssetConfirmation] = useState<AssetConfirmation>()
  const [hasReferencedAssets, setHasReferencedAssets] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [operation, setOperation] = useState<Operation>()
  const [missingLinks, setMissingLinks] = useState<string[]>([])
  const [moves, setMoves] = useState<Move[]>([])
  const queue = useRef<Move[]>([])
  const importInput = useRef<HTMLInputElement>(null)
  const importTarget = useRef<{ parentId: number | null; sectionId?: number }>({ parentId: null })
  const newSection = useRef<number>(undefined)
  const { instance, connectEditor, resetOutline, outline, setOutline, anchor, setAnchor, previewBody,
    panel, setPanel, closePanel, toggleOutline, jump } = useReaderNavigation()
  const [loading, setLoading] = useState<{ id?: number; slow?: boolean }>()
  const prepared = useRef<Article | null>(null)
  const inserted = useRef<{ id: number; focusTitle: boolean } | null>(null)
  const title = useRef<HTMLTextAreaElement>(null)
  const voteButton = useRef<HTMLButtonElement>(null)
  const original = useRef<RichSnapshot & { converted?: RichSnapshot }>({ raw: '', rendered: '' })
  const sourceInput = useRef<SourceEditorHandle>(null)
  const [sourceLoaded, setSourceLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [visualKey, setVisualKey] = useState(0)
  const sourceChanged = useRef(false)
  const composing = useRef(false)
  const afterComposition = useRef<() => void>(null)
  const { article, open, update: updateDraft, updateBlock, reveal, flush, dirty, saving, failure, saveStatus, setComposing } =
    useDocument(saved => setPage(prev => prev && withTitle(prev, saved)))
  const locked = busy || loading !== undefined
  const canEdit = !!session.userId && !!page?.canEdit
  const mode = canEdit ? preferredMode : 'read'
  const { action: assetAction, transferring } = useAssetAction(mode === 'write' && !locked ? article?.id : undefined, instance, setOperation)
  const editing = mode !== 'read'
  const source = mode === 'source'
  const base = standalone ? '/article' : bookURL(username, path)
  const endpoint = bookEndpoint(username, path ?? '')
  const name = article?.title.trim() || untitled

  const { directory, roots, documents, index } = useMemo(() => {
    const directory = documentTree(page?.documents ?? [], page?.sections, moves)
    const roots = rootDocuments(directory)
    const documents = flatten(roots)
    const index = documents.findIndex(node => node.id === article?.id)
    if (index >= 0) documents[index].title = name
    return { directory, roots, documents, index }
  }, [page, moves, article?.id, name])
  const current = documents[index]
  const routeKey = location.state?.chapterId ? String(location.state.chapterId) : docKey
  const selected = article ? current : findChapter(documents, routeKey)
  const pathToChapter = useMemo(() => chapterPath(documents, selected), [documents, selected])
  const passwordTarget = page?.locked ? page.book : pathToChapter.find(d => d.locked)
  const moving = moves.length > 0
  const href = (node: DocumentSummary) => base + '/' + encodeURIComponent(standalone ? node.id : node.slug || node.id)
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
    resetOutline(waitForEditor)
    setRevision(n => n + 1)
    setSourceLoaded(source)
    sourceChanged.current = false
    setError('')
    if (!document.getElementById('initial-article')) window.scrollTo(0, 0)
  }

  async function loadManual(editing: boolean, key?: string, existing?: Article) {
    const manual = await request<Manual>(endpoint + (editing ? '' : '&readonly=true'))
    const chapter = findChapter(flatten(rootDocuments(documentTree(manual.documents, manual.sections))), key)
    if (manual.locked || chapterPath(manual.documents, chapter).some(d => d.locked)) {
      return { manual, doc: undefined, error: '' }
    }
    // 切换读写时，目录仍包含当前文档就保留编辑器和撤销记录。
    const cached = chapter && (chapter.id === existing?.id ? existing : takeInitialDocument(chapter))
    let doc: Article | undefined = cached || undefined
    if (cached && cached !== existing) doc = await loadBlocks(cached)
    if (!doc && chapter) doc = await getArticle(chapter, editing && manual.canEdit)
    return { manual, doc, error: key && !doc ? unavailable : '' }
  }

  // 切章成功后才提交路由。浏览器前进、后退也要等正文保存成功。
  const blocker = useBlocker(({ historyAction, nextLocation }) => {
    if (historyAction === 'REPLACE' || !page) return false
    if (historyAction === 'PUSH' && inserted.current && inserted.current.id === nextLocation.state?.chapterId) return false
    return busy || !!dialog || moving || dirty || saving || composing.current ||
      (!standalone && nextLocation.pathname.startsWith(base + '/'))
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
      const doc = await getArticle(target, editing)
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
        if (!editing && (e.status === 404 || e.status === 403 || e.status === 409)) blocker.proceed()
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
    if (standalone) {
      // 独立文档由单篇接口加载，切换预览时仅更新地址，保留当前草稿和撤销记录。
      if (!page) {
        setPage({ documents: [standalone], sections: [], categoryName: initialCategory, canEdit: true })
        show(standalone, true)
      }
      return
    }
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
    loadManual(preferredMode !== 'read', routeKey).then(({ manual, doc, error }) => {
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
  useLayoutEffect(() => {
    if (!newSection.current) return
    document.querySelector(`.reader-chapters [data-section-id="${newSection.current}"]`)?.scrollIntoView({ block: 'nearest' })
    newSection.current = undefined
  }, [page?.sections])

  function replaceChapter(node?: DocumentSummary) {
    const target = node ? href(node) : base
    // 「最近编辑」的写作意图只在首次打开时生效。
    if (location.pathname === target && location.state?.chapterId === node?.id && !location.state?.edit) return
    void navigate(target + location.search + location.hash, {
      replace: true, preventScrollReset: true, state: { from, chapterId: node?.id },
    })
  }

  // 历史条目保留稳定的 ID，改过 Slug 后也能返回原文。
  useEffect(() => {
    if (current && !standalone) replaceChapter(current)
  }, [current?.id, current?.slug])

  useEffect(() => {
    if (page) document.title = [article && name, page.book?.title].filter(Boolean).join(' · ') + titleSuffix
  }, [name, article?.id, page?.book?.title, titleSuffix])

  const publicPath = !editing && current && page && (!page.book || permissionOf(page.book) === 'public') &&
    pathToChapter.every(d => permissionOf(d) === 'public') ? href(current) : undefined
  const waitingForEditor = !outline || !!previewBody
  const ready = !!page && (!!error || !article || !waitingForEditor)
  useEffect(() => {
    if (standalone && !waitingForEditor && editing && !article?.title && !article?.content) title.current?.select()
  }, [standalone, waitingForEditor, editing])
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
    if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (!e.repeat && !locked && !dialog) save()
    }
  })
  useEffect(() => {
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  const connectSource = useCallback((input: SourceEditorHandle | null) => {
    sourceInput.current = input
    input?.focus()
  }, [])

  if (!page) return error
    ? <div className="reader-feedback" role="alert">{error}<Link className="btn" to={from}>返回知识库</Link></div>
    : <ReaderSkeleton standalone={!!standalone} />

  const { book, categoryName } = page
  const showSkeleton = loading?.slow || (!passwordTarget && !error && documents.length > 0 && (!article || waitingForEditor))
  // 读写切换会复用正文，评论和点赞以刚加载的只读目录为准。
  const showComments = publicPath && !showSkeleton && comments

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
        if (standalone) {
          void navigate(href(standalone) + (next === 'read' ? '' : '?edit=1'), {
            replace: true, preventScrollReset: true, state: { from },
          })
        } else {
          const key = article ? String(article.id) : docKey
          const result = await loadManual(next !== 'read', key, article)
          setPage(result.manual)
          if (result.doc !== article) show(result.doc)
          setError(result.error)
          if (next !== 'read' && !result.manual.canEdit) return
        }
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
    if (!standalone) try { localStorage.setItem(preference, String(next !== 'read')) } catch { /* 仍可在当前页切换 */ }
    return true
  }

  async function saveMove({ id, sourceType, targetId, targetType, placement }: Move) {
    const scope = sourceType === 'section' ? 'sections' : 'documents'
    const result = await request<Directory>(`/api/${scope}/${id}/move`, 'PUT', { targetId, targetType, placement })
    setPage(prev => {
      if (!prev) return prev
      // 移动响应可能比刚刚完成的标题保存更早生成。
      const old = new Map(prev.documents.map(d => [d.id, d]))
      const documents = result.documents.map(d => {
        const latest = old.get(d.id)
        return latest && latest.version > d.version
          ? { ...d, title: latest.title, version: latest.version, updatedAt: latest.updatedAt } : d
      })
      return { ...prev, documents, sections: result.sections }
    })
  }

  async function move(change: Move) {
    if (busy || dialog || !editing) return
    const list = queue.current
    list.push(change)
    setMoves(list.slice())
    if (list.length > 1) return

    if (article) setError('')
    setOperation(undefined)
    let moveError: Operation | undefined
    while (list.length) {
      try {
        await saveMove(list[0])
      } catch (e) {
        moveError = { state: 'error', message: (e as Error).message }
        setOperation(moveError)
      }
      list.shift()
      setMoves(list.slice())
    }
    setOperation(moveError ?? { state: 'saved', savedAt: Date.now() })
  }

  function pickFile(parentId: number | null, sectionId?: number) {
    if (moving || locked) return
    importTarget.current = { parentId, sectionId }
    importInput.current?.click()
  }

  function openInserted(doc: Article, focusTitle: boolean) {
    prepared.current = doc
    inserted.current = { id: doc.id, focusTitle }
    void navigate(href(doc), { state: { from, chapterId: doc.id } })
  }

  async function create(parentId: number | null, sectionId?: number, file?: File) {
    if (!book || moving || locked) return
    if (!editing && !await changeMode('write')) return
    closePanel()
    setBusy(true)
    if (article) setError('')
    setOperation(undefined)
    try {
      if (!await flush()) return
      setOperation({ state: 'saving', message: file ? '正在导入…' : '正在插入…' })
      const target = { bookId: book.id, parentId, sectionId }
      let first: Article
      let added: DocumentSummary[]
      if (file) {
        const { readDocuments } = await import('../components/importDocuments')
        const imported = await readDocuments(file, message => setOperation({ state: 'saving', message }))
        setOperation({ state: 'saving', message: '正在保存文档…' })
        const result = await request<{ documents: DocumentSummary[]; firstContent?: string }>('/api/documents/import', 'POST', {
          ...target, documents: imported.documents, resolveLinks: imported.resolveLinks || undefined,
        })
        added = result.documents
        first = { ...result.documents[0], content: result.firstContent ?? imported.documents[0].content }
        const assets = imported.assetCount ? `、${imported.assetCount} 个附件` : ''
        setMissingLinks(imported.missing)
        const hidden = result.documents.filter(doc => !doc.visible).length
        const notice = hidden ? `，其中 ${hidden} 篇受限文档已隐藏` : ''
        setOperation({ state: 'feedback', message: `已导入 ${result.documents.length} 篇文档${assets}${notice}` })
      } else {
        first = await request<Article>('/api/documents', 'POST', { ...target, title: untitled, content: '' })
        added = [first]
        setOperation(undefined)
      }
      setPage(prev => prev && { ...prev, documents: [...prev.documents, ...added] })
      if (sectionId) {
        // 在分组末尾插入会改变后续分组和文档的位置。刷新失败时仍可打开已创建的文档。
        try {
          setPage(await request<Manual>(endpoint))
        } catch {
          setOperation({ state: 'error', message: '文档已创建，目录顺序未同步，请刷新页面。' })
        }
      }
      openInserted(first, !file)
    } catch (e) {
      setOperation({ state: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  function ask(action: Action) {
    if (moving || locked) return
    setDialogError('')
    setDialog(action)
  }

  async function confirmSection(value: string) {
    if (!book || !dialog || dialog === 'reload' || dialog.type !== 'section' || busy) return
    setBusy(true)
    setDialogError('')
    try {
      if (dialog.action === 'assign') {
        const { node } = dialog
        const targetId = value ? Number(value) : node.sectionId
        if (targetId) await saveMove({ id: node.id, targetType: 'section', targetId, placement: value ? 'inside' : 'after' })
        setOperation({ state: 'feedback', message: value ? '已移入分组' : '已移出分组' })
      } else if (dialog.action === 'dissolve') {
        const { id } = dialog.section
        await request(`/api/sections/${id}`, 'DELETE')
        setPage(prev => prev && {
          ...prev,
          sections: prev.sections.filter(s => s.id !== id),
          documents: prev.documents.map(d => d.sectionId === id ? { ...d, sectionId: null } : d),
        })
        setOperation({ state: 'feedback', message: '已解散分组，文档已保留' })
      } else {
        const creating = dialog.action === 'create'
        const section = creating
          ? await request<BookSection>('/api/sections', 'POST', { bookId: book.id, title: value })
          : await request<BookSection>(`/api/sections/${dialog.section.id}`, 'PUT', { title: value })
        if (creating) newSection.current = section.id
        setPage(prev => prev && {
          ...prev, sections: creating ? [...prev.sections, section] : prev.sections.map(s => s.id === section.id ? section : s),
        })
        setOperation({ state: 'feedback', message: creating ? '已新建分组' : '分组名称已更新' })
      }
      setDialog(undefined)
    } catch (e) {
      setDialogError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function prepareDocument(node: DocumentNode, type: 'placement' | 'duplicate') {
    if (moving || locked || dialog) return
    closePanel()
    if (transferring || instance.current?.view.dom.querySelector('.md-editor-upload-placeholder')) {
      return setOperation({ state: 'feedback', message: '资源仍在上传或转存，请完成后再操作。' })
    }
    setBusy(true)
    setOperation(undefined)
    try {
      if (!await flush()) return
      if (type === 'placement') return ask({ type, node })
      // 菜单也能复制未打开的章节。统一读取保存后的正文和版本，供确认和提交使用。
      const doc = await getArticle(node, true)
      const draft = duplicateContent(doc.content, window.location.origin)
      ask({ type: 'duplicate', node: { ...node, title: doc.title, version: doc.version }, draft })
    } catch (e) {
      setOperation({ state: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  function openMoved(doc: DocumentSummary, destination?: Book) {
    if (destination) {
      void navigate(documentURL(username, destination.path, doc.slug || doc.id), {
        replace: true, state: { from, chapterId: doc.id, edit: true },
      })
    } else {
      void navigate('/article/' + doc.id + '?edit=1', { replace: true, state: { from } })
    }
  }

  async function placeDocument({ book: target, category, access, password }: Placement) {
    if (!dialog || dialog === 'reload' || dialog.type !== 'placement' || busy) return
    // 打开弹窗前已等待保存完成，从最新目录取版本，避免提交保存前的旧版本号。
    const node = documents.find(d => d.id === dialog.node.id)
    if (!node) return
    setBusy(true)
    setDialogError('')
    try {
      const moved = await request<DocumentSummary>(`/api/documents/${node.id}/placement`, 'PUT', {
        bookId: target?.id, categoryId: category?.id, version: node.version, access, password,
        expectedPermission: permissionOf(node), expectedTargetPermission: target && permissionOf(target),
      })
      setDialog(undefined)
      if (standalone && !target) {
        setPage({ documents: [moved], sections: [], canEdit: true, categoryName: category?.name })
        if (article) open({ ...moved, content: article.content, blocks: article.blocks })
        setOperation({ state: 'feedback', message: '文档已移动' })
      } else if (article?.id !== moved.id) {
        setPage(prev => prev && { ...prev, documents: prev.documents.filter(d => d.id !== moved.id) })
        setOperation({ state: 'feedback', message: '文档已移动' })
      } else openMoved(moved, target)
    } catch (e) {
      setDialogError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function savePermission(permission: Permission, password?: string) {
    if (!dialog || dialog === 'reload' || dialog.type !== 'permission' || busy) return
    const { target } = dialog
    const isDocument = 'children' in target
    setBusy(true)
    setDialogError('')
    try {
      // 放宽上级权限前先保存当前稿件，防止公开旧正文。隐藏不需要等保存。
      if (permission !== 'hidden' && (!isDocument || pathToChapter.some(d => d.id === target.id)) && !await flush()) {
        closePanel()
        setDialog(undefined)
        return
      }
      const scope = isDocument ? 'documents' : 'books'
      const access = await request<Access>(`/api/${scope}/${target.id}/permission`, 'PUT', {
        permission, password, expectedBookId: isDocument ? target.bookId : undefined,
        expectedParentId: isDocument ? target.parentId ?? 0 : undefined,
      })
      setPage(prev => prev && (isDocument
        ? { ...prev, documents: prev.documents.map(d => d.id === target.id ? { ...d, ...access } : d) }
        : { ...prev, book: { ...target, ...access } }))
      setOperation({ state: 'feedback', message: isDocument ? '文档权限已更新' : '手册权限已更新' })
      setDialog(undefined)
    } catch (e) {
      setDialogError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function confirmAction(slug: string) {
    if (!dialog || dialog === 'reload' || dialog.type === 'permission' || dialog.type === 'section' || dialog.type === 'placement' || busy) return
    const { type, node } = dialog
    const url = `/api/documents/${node.id}`
    setBusy(true)
    setDialogError('')
    try {
      if (dialog.type === 'duplicate') {
        const { content, externalCount } = dialog.draft
        const result = await request<Directory & { document: Article }>(
          url + '/duplicate', 'POST', { version: node.version, content })
        setDialog(undefined)
        if (standalone) {
          void navigate('/article/' + result.document.id + '?edit=1', { state: { from } })
          return
        }
        setPage(prev => prev && { ...prev, documents: result.documents, sections: result.sections })
        setOperation({ state: 'feedback', message: '已创建隐藏副本' + (externalCount ? `，${externalCount} 项资源保留原链接` : '') })
        openInserted(result.document, true)
        return
      }
      if (type === 'slug') {
        const result = await request<DocumentSummary>(url + '/slug', 'PUT', { slug, expectedBookId: node.bookId })
        setPage(prev => prev && { ...prev, documents: prev.documents.map(d =>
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
      await request(`${url}?expectedBookId=${node.bookId}&cascade=${node.children.length > 0}`, 'DELETE')
      if (standalone) {
        void navigate(from, { replace: true })
        return
      }
      setPage(prev => prev && { ...prev, documents: prev.documents.filter(d => !subtree.has(d.id)) })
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
      setDialogError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function reload() {
    setDialog(undefined)
    if (!article) return
    setBusy(true)
    request<Article>(`/api/documents/${article.id}`).then(doc => loadBlocks(doc)).then(async doc => {
      // 另一个窗口可能已把本文移入或移出手册，不能套用旧目录的归属和权限。
      if (doc.bookId !== article.bookId || standalone) {
        const catalog = await getLibrary(username, 'locations')
        if (doc.bookId) {
          const destination = catalog.books.find(item => item.id === doc.bookId)
          if (!destination) throw new Error('无法找到目标手册，请刷新页面。')
          return openMoved(doc, destination)
        }
        if (!standalone) return openMoved(doc)
        const category = catalog.categories.find(item => item.id === doc.categoryId)
        setPage({ documents: [doc], sections: [], canEdit: true, categoryName: category?.name })
      } else {
        const result = await loadManual(editing, String(doc.id), doc)
        if (!result.doc) throw new Error('文档位置或权限已变化，请刷新后重试。')
        setPage(result.manual)
      }
      show(doc)
    }).catch(e => setError(e.message)).finally(() => setBusy(false))
  }

  function recordRich(editor: RichEditor, transaction?: RichEditor['state']['tr']) {
    if (mode !== 'write' || editor !== instance.current || editor.isDestroyed || !editor.isEditable || editor.view.composing) return
    const markdown = editor.getMarkdown()
    // 撤销和重做整篇转换时也保留编辑器无法往返渲染的原始 Markdown。
    const { converted } = original.current
    const { raw, rendered } = converted?.rendered === markdown ? converted : original.current
    const step = transaction?.steps.length === 1 ? transaction.steps[0] : undefined
    if (article && markdown !== rendered && editor.markdown && transaction && step &&
      'attr' in step && (step.attr === 'src' || step.attr === 'url')) {
      const before = editor.markdown.serialize(transaction.before.toJSON())
      if (before !== article.content) {
        const content = replaceAssetLink(article.content, before, markdown)
        // 只有原文换址后仍与当前编辑器完全一致，才采用保留原格式的版本。
        if (content && editor.markdown.serialize(editor.markdown.parse(content)) === markdown) {
          return update({ content })
        }
      }
    }
    const newline = raw.match(/\r\n?|\n/)?.[0] ?? '\n'
    update({ content: markdown === rendered ? raw : markdown.replace(/\r\n?|\n/g, newline) })
  }

  function focusEditor() {
    requestAnimationFrame(() => {
      if (source) sourceInput.current?.focus()
      else if (instance.current && !instance.current.isDestroyed) instance.current.view.focus()
    })
  }

  async function copyAssets(id: number, edit: AssetEdit, convert: boolean) {
    function finish(urls?: ReadonlyMap<string, string>, message?: string) {
      setAssetConfirmation(undefined)
      setBusy(false)
      if (urls && !edit.apply(urls)) {
        setOperation({ state: 'error', message: '正文已变化，请重新操作。' })
      } else if (message) setOperation({ state: 'feedback', message })
      focusEditor()
    }
    setBusy(true)
    setOperation(undefined)
    const resolve = convert ? resolveAssets : resolvePastedAssets
    let result: Awaited<ReturnType<typeof resolve>>
    const timer = window.setTimeout(() => setOperation({ state: 'feedback', message: '正在处理资源…' }), 500)
    try {
      result = await resolve(id, edit.sources)
    } catch {
      return convert ? finish(undefined, '暂时无法核实资源来源，请稍后重试。')
        : finish(new Map(), '暂时无法核实资源来源，已保留原引用。')
    } finally {
      window.clearTimeout(timer)
    }
    setOperation(undefined)
    if ('reference' in result) return finish(new Map(), result.notice)
    const { replacements, requiresConfirmation, ...details } = result
    if (convert && !replacements.size) return finish(undefined, details.notice || '没有可转存的资源。')
    if (convert || requiresConfirmation) {
      setAssetConfirmation({
        ...details, convert,
        finish: choice => finish(choice === 'copy' ? replacements : choice === 'reference' ? new Map() : undefined),
      })
    } else finish(replacements, details.notice)
  }

  function pasteAssets(event: ClipboardEvent) {
    if (!article || !editing || locked || composing.current || (event.target as Element).closest('[data-md-editor-custom-block]')) return
    const editor = instance.current
    const edit = source ? sourceInput.current?.assetEdit(article.id, event.nativeEvent)
      : editor?.isEditable && editor.view.dom.contains(event.target as Node)
        ? richAssetPaste(editor, article.id, event.clipboardData) : undefined
    if (!edit?.sources.length) return
    event.preventDefault()
    event.stopPropagation()
    void copyAssets(article.id, edit, false)
  }

  // 打开菜单时按转存规则检查当前草稿，避免每次输入都解析全文。
  function checkAssetReferences(id: number) {
    setHasReferencedAssets(article?.id === id && findDocumentAssets(article.content, id, window.location.origin).length > 0)
  }

  function convertAssets() {
    if (!article || !editing || locked) return
    closePanel()
    const editor = instance.current
    const edit = source ? sourceInput.current?.assetEdit(article.id)
      : editor && existingRichAssets(editor, article, raw => {
        original.current.converted = { raw, rendered: editor.getMarkdown() }
        update({ content: raw })
      })
    if (!edit?.sources.length) return setOperation({ state: 'feedback', message: '本文没有引用其他文档的资源。' })
    void copyAssets(article.id, edit, true)
  }

  let toolbarStatus = editing ? saveStatus : failure
  if (moving || operation?.state === 'saving') {
    toolbarStatus = { state: 'saving', mode: 'auto' }
  } else if (editing && operation?.state === 'saved' &&
    (!saveStatus || (saveStatus.state === 'saved' && operation.savedAt > saveStatus.savedAt))) {
    toolbarStatus = operation
  }

  if (book && page.locked) return <main className="reader-feedback">
    <UnlockForm scope="book" title={book.title} busy={busy} error={dialogError} onUnlock={unlock} />
    <Link className="back-link" to={from}>返回知识库</Link>
  </main>

  const mobileOutline = article && !source && <MobileOutline open={panel === 'outline'} onToggle={toggleOutline}
    heading={outline?.find(h => h.id === anchor)?.title} compact={!!standalone} />

  return <main className={book ? 'reader-shell' : 'reader-shell reader-standalone'} data-panel={panel} data-source={source || undefined}>
    <ReaderTools canEdit={canEdit} mode={mode} article={articleForExport(current, article, canEdit)} appearance={appearance} book={book} chapters={book && editing ? documents : undefined}
      restricted={(!!book && permissionOf(book) !== 'public') || pathToChapter.some(d => permissionOf(d) !== 'public')}
      canShare={book?.visible !== false && pathToChapter.every(d => d.visible)} disabled={locked || moving || showSkeleton} status={toolbarStatus}
      outlineOpen={panel === 'outline'} onToggleOutline={toggleOutline} mobileOutline={standalone && mobileOutline}
      error={failure?.message ?? (operation?.state === 'error' ? operation.message : undefined)}
      feedback={operation?.state === 'feedback' || operation?.state === 'saving' ? operation.message : ''}
      onInsertBlock={() => finishInput(() => { if (instance.current) insertCustomBlock(instance.current, secretBlock.name) })}
      onMode={next => finishInput(() => void changeMode(next))} onSave={save} onImport={() => pickFile(null)} />
    {book && editing && <input hidden ref={importInput} type="file" accept=".md,.markdown,.zip" onChange={e => {
      const file = e.currentTarget.files?.[0]
      e.currentTarget.value = ''
      const { parentId, sectionId } = importTarget.current
      if (file) finishInput(() => void create(parentId, sectionId, file))
    }} />}
    {book && <nav className="reader-mobile" aria-label="移动端导航">
      <MobileChapters open={panel === 'chapters'} setPanel={setPanel} />
      {mobileOutline}
    </nav>}
    {panel && <button className="reader-backdrop" aria-label="关闭导航" tabIndex={-1} onClick={closePanel} />}
    {book && <aside className="reader-chapters" id="reader-chapters" inert={panel === 'outline'}>
      <div className="reader-book">
        <img src={book.cover || '/covers/sea.svg'} data-svg={isSvgCover(book.cover)} alt="" />
        <div className="reader-book-info">
          <strong>{book.title}</strong>
          {categoryName && <Link className="reader-book-category" to={profileBooksURL(book.username, book.categoryId)}
            aria-label={`查看分类「${categoryName}」`} title={categoryName}>
            <LuFolder aria-hidden /><span>{categoryName}</span>
          </Link>}
        </div>
        {editing && <BookPermissionButton permission={permissionOf(book)} disabled={locked || moving}
          onClick={() => ask({ type: 'permission', target: book })} />}
        {editing && <>
          <button className="icon-btn" title="新建文档或分组" aria-label="新建文档或分组" disabled={locked || moving}
            popoverTarget="reader-create"><LuPlus /></button>
          <div id="reader-create" className="reader-menu" popover="auto" onClickCapture={e => e.currentTarget.hidePopover()}>
            <button onClick={() => finishInput(() => void create(null))}><LuFilePlus2 />新建文档</button>
            <button onClick={() => ask({ type: 'section', action: 'create' })}><LuListPlus />新建分组</button>
          </div>
        </>}
      </div>
      <DocumentSidebar label="手册目录" nodes={directory} selectedId={loading?.id ?? selected?.id}
        chapterLink={chapterLink} mobileOpen={panel === 'chapters'}
        editor={editing ? props => <SidebarEditor {...props} disabled={locked} moving={moving}
          onInsertInSection={id => finishInput(() => void create(null, id))} onImportInSection={id => pickFile(null, id)}
          onRenameSection={section => ask({ type: 'section', action: 'rename', section })}
          onDissolveSection={section => ask({ type: 'section', action: 'dissolve', section })}
          onAssignSection={node => ask({ type: 'section', action: 'assign', node })}
          onRequestPlacement={node => finishInput(() => void prepareDocument(node, 'placement'))}
          onInsertChild={id => finishInput(() => void create(id))} onImportChild={pickFile}
          onDuplicate={node => finishInput(() => void prepareDocument(node, 'duplicate'))}
          onOpenMenu={checkAssetReferences} onConvertAssets={hasReferencedAssets ? () => finishInput(convertAssets) : undefined}
          onRequestDelete={node => ask({ type: 'delete', node })} onRequestSlugChange={node => ask({ type: 'slug', node })}
          onRequestPermission={node => ask({ type: 'permission', target: node })}
          onMove={move} /> : undefined} />
    </aside>}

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
      {book && !article && !error && !documents.length && <div className="reader-feedback">
        <LuBookOpen size={34} /><h1>{book.title}</h1>
        <p>{book.description}</p>{editing ? '这本手册还没有文档' : '这本手册暂无可见文档'}
        {canEdit && <button className="btn primary" disabled={locked} onClick={() => void create(null)}>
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
          onPasteCapture={pasteAssets}>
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
            }} /> : <h1 className="reader-title">{name}</h1>}
          {standalone && current && editing ? <div className="reader-meta reader-document-actions">
            <button type="button" aria-haspopup="dialog" title="移动文档"
              onClick={() => finishInput(() => void prepareDocument(current, 'placement'))}>
              <LuFolder /><span>{categoryName || '未分类'}</span><LuChevronDown />
            </button>
            <DocumentPermissionButton permission={permissionOf(current)} onClick={() => ask({ type: 'permission', target: current })} />
            <button title="文档操作" aria-label="文档操作" popoverTarget="document-options"><LuEllipsis /></button>
            <div id="document-options" className="reader-menu" popover="auto" onClickCapture={e => e.currentTarget.hidePopover()}
              onBeforeToggle={e => { if (e.newState === 'open') checkAssetReferences(article.id) }}>
              <button onClick={() => finishInput(() => void prepareDocument(current, 'placement'))}><LuFolder />移动文档</button>
              <button onClick={() => finishInput(() => void prepareDocument(current, 'duplicate'))}><LuFiles />创建副本</button>
              {hasReferencedAssets && <button onClick={() => finishInput(convertAssets)}><LuFolderInput />转存引用资源</button>}
              <hr />
              <button className="danger" onClick={() => ask({ type: 'delete', node: current })}><LuTrash2 />删除文档</button>
            </div>
          </div> : <ReaderMeta article={article} voteButton={showComments ? voteButton : undefined} />}
          <div className="reader-body" hidden={source} data-empty={editing && !article.content}
            onCompositionStart={compositionStart} onCompositionEnd={() => {
              const editor = instance.current
              queueMicrotask(() => { if (editor) recordRich(editor); compositionEnd() })
            }}>
            <DocumentEditor key={visualKey} article={article} theme={appearance} reveal={reveal}
              update={mode === 'write' ? updateBlock : undefined}
              onInvalidBlocks={() => {
                setMode('source')
                setSourceLoaded(true)
                setOperation({ state: 'error', message: '加密块需要独立显示。请检查并移除包住整块的代码围栏、注释或其他容器。' })
              }}
              onUpload={mode === 'write' ? (file, signal) => uploadFile(article.id, file, signal) : undefined}
              renderUploadError={renderUploadError}
              renderAssetActions={assetAction}
              onCreate={({ editor }) => {
                if (!connectEditor(editor)) return
                original.current = { raw: article.content, rendered: editor.getMarkdown() }
              }}
              onUpdate={({ editor, transaction }) => recordRich(editor, transaction)}
              onOutlineChange={setOutline} onActiveAnchorChange={setAnchor} />
          </div>
          {(source || sourceLoaded) && <Suspense fallback={<div role="status">正在载入源码编辑器…</div>}>
            <SourceEditor appearance={appearance} ref={source ? connectSource : undefined} markdown={article.content}
              blocks={article.blocks?.map(({ id, content }) => ({ id, content: content ?? '' }))}
              hidden={!source} readOnly={!source} onCompositionStart={compositionStart} onCompositionEnd={compositionEnd}
              onChange={(read, changes) => {
                sourceChanged.current = true
                const contents = new Map(changes?.map(b => [b.id, b.content]))
                const blocks = article.blocks?.map(b => contents.has(b.id) ? { ...b, content: contents.get(b.id) } : b)
                update({ content: read(), blocks })
              }} />
          </Suspense>}
        </div>
        {!showSkeleton && documents.length > 1 && <nav className="reader-nearby" aria-label="翻页">
          {index > 0 && <Link rel="prev" {...chapterLink(documents[index - 1])}><span><LuArrowLeft />上一篇</span>{documents[index - 1].title}</Link>}
          {documents[index + 1] && <Link rel="next" {...chapterLink(documents[index + 1])}><span>下一篇<LuArrowRight /></span>{documents[index + 1].title}</Link>}
        </nav>}
        {showComments && <Comments key={`comments-${article.id}`} {...comments} dark={appearance === 'dark'}
          article={article} voteButton={voteButton} />}
      </>}
    </article>
    {(article || showSkeleton) && !source && <ReaderOutline items={article && !previewBody ? outline : undefined}
      activeId={anchor} mobileOpen={panel === 'outline'} jump={loading || showSkeleton ? undefined : jump} />}
    {assetConfirmation && <AssetCopyDialog {...assetConfirmation} />}
    {missingLinks.length > 0 && <EditorDialog form className="chapter-dialog" title="已导入，部分文件缺失"
      confirmLabel="知道了" onConfirm={() => setMissingLinks([])} onDismiss={() => setMissingLinks([])}>
      <p>ZIP 中找不到以下 {missingLinks.length} 个引用的文件，已保留原链接。</p>
      <ul className="import-missing">{missingLinks.map(link => <li key={link}>{link}</li>)}</ul>
    </EditorDialog>}
    {dialog === 'reload' ? <EditorDialog form className="chapter-dialog" title="重新加载服务器版本"
      confirmLabel="重新加载" onConfirm={reload} onDismiss={() => setDialog(undefined)}>
      <p>重新加载将丢弃本地未保存的修改。确定继续吗？</p>
    </EditorDialog> : dialog?.type === 'section' ? <SectionDialog dialog={dialog} sections={page.sections}
      busy={busy} error={dialogError} onCancel={() => setDialog(undefined)} onConfirm={confirmSection} />
    : dialog?.type === 'placement' ? <PlacementDialog username={username} node={dialog.node} book={book}
      inherited={!!book && !!inheritedHint(book, documents, dialog.node)}
      busy={busy} error={dialogError} onClearError={() => setDialogError('')}
      onCancel={() => setDialog(undefined)} onConfirm={placeDocument} />
    : dialog?.type === 'permission' ? <PermissionDialog
      scope={'children' in dialog.target ? 'document' : 'book'} title={dialog.target.title}
      permission={permissionOf(dialog.target)} nested={'children' in dialog.target && !!dialog.target.children.length}
      inherited={book && 'children' in dialog.target ? inheritedHint(book, documents, dialog.target) : undefined}
      busy={busy} error={dialogError} onCancel={() => setDialog(undefined)} onConfirm={savePermission} />
    : dialog && <DocumentDialog action={dialog} base={base} busy={busy} error={dialogError}
      onCancel={() => setDialog(undefined)} onConfirm={confirmAction} />}
  </main>
}
