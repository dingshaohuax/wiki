import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  LuCheck, LuCodeXml, LuCopy, LuEllipsis, LuEye, LuLink2, LuList, LuLockKeyhole, LuPencil, LuSave, LuUpload,
} from 'react-icons/lu'
import { EditorDialog, type EditorTheme } from '@dingshaohuax/md-editor'
import { visibleArticle, withoutBlocks } from '../api/blocks'
import type { Article } from '../api/wiki'
import { articleShareLink, type ArticleBook } from '../pages/articleMenu'
import type { SaveState } from '../pages/useDocument'
import DownloadButton from './DownloadButton'
import type { ExportOptions } from './exportDocuments'
import ReaderTheme from './ReaderTheme'
import SaveStatus from './SaveStatus'
import './article-link.css'

export type Mode = 'read' | 'write' | 'source'

const SourceEditor = lazy(() => import('./source'))

type OutlineProps = {
  outlineOpen: boolean
  onToggleOutline: () => void
  mobileOutline?: ReactNode
}

type Props = OutlineProps & ExportOptions & {
  canEdit: boolean
  mode: Mode
  article?: Article
  canShare?: boolean
  disabled: boolean
  status?: SaveState
  error?: string
  onMode: (mode: Mode) => void
  onSave: () => void
  onImport: () => void
  onInsertBlock: () => void
  appearance: EditorTheme
  feedback: string
}

function Toolbar({ showOutline, outlineOpen, onToggleOutline, children }: OutlineProps & { showOutline: boolean; children: ReactNode }) {
  const target = document.getElementById('reader-controls')
  if (!target) return null
  return createPortal(<div className="reader-tools">
    {showOutline && <button className="reader-outline-toggle" aria-controls="reader-outline"
      aria-expanded={outlineOpen} aria-label="本文目录" onClick={onToggleOutline}><LuList />目录</button>}
    {children}
  </div>, target)
}

function CopyButton({ text, linkLabel, disabled }: { text: string; linkLabel?: string; disabled?: boolean }) {
  const label = linkLabel ? '复制' + linkLabel : '复制 Markdown 正文'
  const notice = useRef<HTMLDivElement>(null)
  const [result, setResult] = useState<{ copied: boolean }>()

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setResult({ copied: true })
    } catch {
      setResult({ copied: false })
    }
  }

  useEffect(() => {
    const panel = notice.current
    if (!result || !panel) return
    panel.showPopover()
    if (!result.copied) {
      const input = panel.querySelector('textarea') ?? panel.querySelector('input')
      input?.focus()
      input?.select()
      return
    }
    const timer = window.setTimeout(() => panel.hidePopover(), 2400)
    return () => window.clearTimeout(timer)
  }, [result])

  return <>
    <button title={label} aria-label={label} disabled={disabled || !text} onClick={copy}>
      {linkLabel ? <LuLink2 /> : <LuCopy style={{ scale: 0.8 }} strokeWidth={2.5} />}
    </button>
    <div ref={notice} className="reader-menu reader-copy-notice" popover="auto"
      onToggle={e => { if (e.newState === 'closed') setResult(undefined) }}>
      {result && (result.copied ? <span role="status">
        <LuCheck aria-hidden="true" strokeWidth={2.75} />
        {linkLabel ?? 'Markdown 正文'}已复制
      </span> :
        <label>自动复制失败，请手动{label}
          {linkLabel ? <input readOnly value={text} onClick={e => e.currentTarget.select()} /> :
            <textarea readOnly rows={6} value={text} onClick={e => e.currentTarget.select()} />}
        </label>)}
    </div>
  </>
}

function ArticleCopyActions({ article, book, canShare = true, disabled }: {
  article: Article; book?: ArticleBook; canShare?: boolean; disabled?: boolean
}) {
  const share = articleShareLink(article, book)
  return <>
    <CopyButton text={withoutBlocks(article)} disabled={disabled} />
    {canShare && <CopyButton linkLabel={share.label} text={location.origin + share.path} disabled={disabled} />}
  </>
}

function ViewSource({ article, appearance, disabled }: { article: Article; appearance: EditorTheme; disabled?: boolean }) {
  const [snapshot, setSnapshot] = useState<Article>()
  const [source, setSource] = useState<string>()
  const [error, setError] = useState('')
  const close = () => { setSnapshot(undefined); setSource(undefined); setError('') }
  useEffect(() => {
    if (!snapshot) return
    const controller = new AbortController()
    visibleArticle(snapshot, controller.signal).then(doc => {
      if (!controller.signal.aborted) setSource(doc.content)
    }).catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [snapshot])
  return <>
    <button aria-label="查看源码" title="查看源码" disabled={disabled} onClick={() => setSnapshot(article)}><LuCodeXml /></button>
    {snapshot && createPortal(<EditorDialog className="chapter-dialog source-dialog" title="Markdown 源码（只读）"
      confirmLabel="关闭" onDismiss={close} onConfirm={close}>
      {error ? <p role="alert">{error}</p> : source === undefined ? <p role="status">正在读取正文…</p> :
        <Suspense fallback={<div role="status">正在载入源码…</div>}>
          <SourceEditor appearance={appearance} readOnly markdown={source} />
        </Suspense>}
    </EditorDialog>, document.body)}
  </>
}

export function StandaloneTools({ article, book, restricted, appearance, mobileOutline, ...outline }: OutlineProps & {
  article: Article; book?: ArticleBook; restricted: boolean; appearance: EditorTheme
}) {
  return <Toolbar showOutline {...outline}>
    <ViewSource key={`source-${article.id}`} article={article} appearance={appearance} />
    <ArticleCopyActions key={article.id} article={article} book={book} />
    <DownloadButton article={article} restricted={restricted} refresh />
    {mobileOutline}
  </Toolbar>
}

export default function ReaderTools({ canEdit, mode, article, book, chapters, restricted, canShare, disabled, status, error, onMode, onSave, onImport, onInsertBlock, appearance,
  outlineOpen, onToggleOutline, mobileOutline, feedback }: Props) {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const viewport = matchMedia('(max-width: 540px)')
    function sync() { setCompact(viewport.matches) }
    sync()
    viewport.addEventListener('change', sync)
    return () => viewport.removeEventListener('change', sync)
  }, [])

  const editing = mode !== 'read'
  const source = mode === 'source'
  const change = editing ? '只读' : '编辑'
  const switcher = source ? '可视化' : '源码'
  const collapsed = compact && editing
  const download = <DownloadButton article={article} book={book} chapters={chapters} restricted={restricted} refresh={!canEdit}
    disabled={disabled} collapsed={collapsed} />
  const saveDisabled = status?.state === 'saving' || (status?.state === 'error' && status.needsRefresh)
  const editActions = editing && <>
    <button aria-label="保存" title="保存" aria-keyshortcuts="Control+S Meta+S"
      disabled={disabled || saveDisabled || !article} onClick={onSave}><LuSave />{collapsed && '保存'}</button>
    {!source && <button aria-label="插入加密块" title="插入加密块" disabled={disabled || !article} onClick={onInsertBlock}>
      <LuLockKeyhole />{collapsed && '插入加密块'}
    </button>}
    <button aria-label={switcher} title={switcher} aria-pressed={source}
      disabled={disabled || !article} onClick={() => onMode(source ? 'write' : 'source')}>
      <LuCodeXml />{collapsed && switcher}
    </button>
    {book && <button aria-label="导入" title="导入 Markdown 或 ZIP" disabled={disabled} onClick={onImport}>
      <LuUpload />{collapsed && '导入'}
    </button>}
  </>

  return <Toolbar showOutline={!!article && !source} outlineOpen={outlineOpen} onToggleOutline={onToggleOutline}>
    {(editing || status || error || feedback) &&
      <SaveStatus key={article?.id} status={status} error={error} feedback={feedback} />}
    {!collapsed && editActions}
    {!editing && article && <ViewSource key={`source-${article.id}`} article={article} appearance={appearance} disabled={disabled} />}
    {article && <ArticleCopyActions key={`copy-${article.id}`} article={article} book={book} canShare={canShare} disabled={disabled} />}
    {!collapsed && download}
    {canEdit && <button aria-label={change} title={change} disabled={disabled} onClick={() => onMode(editing ? 'read' : 'write')}>
      {editing ? <LuEye /> : <LuPencil />}
    </button>}
    {mobileOutline}
    {collapsed && <>
      <button aria-label="更多操作" title="更多操作" popoverTarget="reader-more"><LuEllipsis /></button>
      <div id="reader-more" className="reader-menu" role="group" aria-label="更多操作" popover="auto"
        onClickCapture={e => { if ((e.target as Element).closest('button:enabled')) e.currentTarget.hidePopover() }}>
        {editActions}{download}
        <ReaderTheme collapsed />
      </div>
    </>}
  </Toolbar>
}
