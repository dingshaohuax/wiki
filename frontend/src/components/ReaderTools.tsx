import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  LuCheck, LuCodeXml, LuDownload, LuEllipsis, LuEye, LuImages, LuImagePlus, LuLink2, LuList, LuPencil, LuSave, LuUpload,
} from 'react-icons/lu'
import type { Article } from '../api/wiki'
import type { SaveState } from '../pages/useDocument'
import SaveStatus from './SaveStatus'
import './article-link.css'

export type Mode = 'read' | 'write' | 'source'

type OutlineProps = {
  outlineOpen: boolean
  onToggleOutline: () => void
}

type Props = OutlineProps & {
  admin: boolean
  mode: Mode
  article?: Article
  canShare?: boolean
  disabled: boolean
  status?: SaveState
  error?: string
  onMode: (mode: Mode) => void
  onSave: () => void
  onImport: () => void
  referenceImages: boolean
  onReferenceImages: (reference: boolean) => void
  onConvertImages: () => void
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

function ArticleLink({ id, disabled }: { id: number; disabled?: boolean }) {
  const url = `${location.origin}/article/${id}`
  const notice = useRef<HTMLDivElement>(null)
  const [result, setResult] = useState<{ copied: boolean }>()

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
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
      const input = panel.querySelector('input')
      input?.focus()
      input?.select()
      return
    }
    const timer = window.setTimeout(() => panel.hidePopover(), 2400)
    return () => window.clearTimeout(timer)
  }, [result])

  return <>
    <button className="reader-article-link" title="复制独立阅读链接" aria-label="复制独立阅读链接" disabled={disabled} onClick={copy}>
      <LuLink2 />
    </button>
    <div ref={notice} className="reader-menu reader-copy-notice" popover="auto">
      {result && (result.copied ? <span role="status">独立阅读链接已复制</span> :
        <label>自动复制失败，请手动复制独立阅读链接<input readOnly value={url} onClick={e => e.currentTarget.select()} /></label>)}
    </div>
  </>
}

function download(article: Article) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([article.content], { type: 'text/markdown;charset=utf-8' }))
  link.download = (article.title.trim() || '未命名文档') + '.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function DownloadButton({ article, collapsed }: { article?: Article; collapsed?: boolean }) {
  return <button aria-label="导出" title="导出 Markdown" disabled={!article} onClick={() => article && download(article)}>
    <LuDownload />{collapsed && '导出'}
  </button>
}

export function StandaloneTools({ article, ...outline }: OutlineProps & { article: Article }) {
  return <Toolbar showOutline {...outline}>
    <ArticleLink key={`link-${article.id}`} id={article.id} />
    <DownloadButton article={article} />
  </Toolbar>
}

export default function ReaderTools({ admin, mode, article, canShare = true, disabled, status, error, onMode, onSave, onImport,
  referenceImages, onReferenceImages, onConvertImages, outlineOpen, onToggleOutline, feedback }: Props) {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const viewport = matchMedia('(max-width: 540px)')
    function sync() { setCompact(viewport.matches) }
    sync()
    viewport.addEventListener('change', sync)
    return () => viewport.removeEventListener('change', sync)
  }, [])

  const editing = admin && mode !== 'read'
  const source = mode === 'source'
  const change = editing ? '只读' : '编辑'
  const switcher = source ? '可视化' : '源码'
  const collapsed = compact && editing
  const saveDisabled = status?.state === 'saving' || (status?.state === 'error' && status.needsRefresh)
  const imageActions = <div className="reader-image-actions">
    <span>跨文档粘贴图片</span>
    {[false, true].map(reference =>
      <button key={String(reference)} disabled={disabled || !article} aria-pressed={referenceImages === reference}
        onClick={() => onReferenceImages(reference)}>
        <LuCheck style={{ visibility: referenceImages === reference ? 'visible' : 'hidden' }} />
        {reference ? '引用原图，跟随来源权限' : '复制到本文，跟随本文权限'}
      </button>)}
    <button disabled={disabled || !article} onClick={onConvertImages}><LuImagePlus />将已有引用转为本文图片…</button>
  </div>
  const editActions = editing && <>
    <button aria-label="保存" title="保存" aria-keyshortcuts="Control+S Meta+S"
      disabled={disabled || saveDisabled || !article} onClick={onSave}><LuSave />{collapsed && '保存'}</button>
    <button aria-label={switcher} title={switcher} aria-pressed={source}
      disabled={disabled || !article} onClick={() => onMode(source ? 'write' : 'source')}>
      <LuCodeXml />{collapsed && switcher}
    </button>
    {!collapsed && <>
      <button aria-label="跨文档图片" title={referenceImages ? '跨文档图片（引用原图）' : '跨文档图片'}
        disabled={disabled || !article} popoverTarget="reader-images" aria-pressed={referenceImages}><LuImages /></button>
      <div id="reader-images" className="reader-menu" popover="auto"
        onClick={e => { if ((e.target as Element).closest('button')) e.currentTarget.hidePopover() }}>
        {imageActions}
      </div>
    </>}
    <button aria-label="导入" title="导入 Markdown 或 ZIP" disabled={disabled} onClick={onImport}>
      <LuUpload />{collapsed && '导入'}
    </button>
  </>

  return <Toolbar showOutline={!!article && !source} outlineOpen={outlineOpen} onToggleOutline={onToggleOutline}>
    {(editing || status || error || feedback) &&
      <SaveStatus key={article?.id} status={status} error={error} feedback={feedback} />}
    {!collapsed && editActions}
    {article && canShare && <ArticleLink key={`link-${article.id}`} id={article.id} disabled={disabled} />}
    {!collapsed && <DownloadButton article={article} />}
    {admin && <button aria-label={change} title={change} disabled={disabled} onClick={() => onMode(editing ? 'read' : 'write')}>
      {editing ? <LuEye /> : <LuPencil />}
    </button>}
    {collapsed && <>
      <button aria-label="更多操作" title="更多操作" popoverTarget="reader-more"><LuEllipsis /></button>
      <div id="reader-more" className="reader-menu" role="group" aria-label="更多操作" popover="auto"
        onClickCapture={e => { if ((e.target as Element).closest('button:enabled')) e.currentTarget.hidePopover() }}>
        {editActions}<DownloadButton article={article} collapsed />{imageActions}
      </div>
    </>}
  </Toolbar>
}
