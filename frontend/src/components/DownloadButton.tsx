import { EditorDialog } from '@dingshaohuax/md-editor'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuBookOpen, LuDownload, LuFileArchive, LuFileText, LuX } from 'react-icons/lu'
import { visibleArticle } from '../api/blocks'
import type { Article } from '../api/wiki'
import type { ExportOptions } from './exportDocuments'

function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function ExportDialog({ article, book, chapters, restricted, refresh, close }: ExportOptions & { article: Article; close: () => void }) {
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const title = article.title.trim() || '未命名文档'

  async function exportFile(all: boolean, markdown = false) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setError('')
    setProgress(markdown ? '正在导出正文…' : '正在打包文档…')
    try {
      if (markdown) {
        const doc = await visibleArticle(article, signal, refresh)
        signal.throwIfAborted()
        download(new Blob([doc.content], { type: 'text/markdown;charset=utf-8' }), title + '.md')
        return close()
      }
      const { readExportArticles, exportDocuments } = await import('./exportDocuments')
      const articles = await readExportArticles(article, { book, chapters: all ? chapters : undefined, restricted, refresh }, setProgress, signal)
      const blob = await exportDocuments(articles, location.origin, setProgress, signal, book)
      signal.throwIfAborted()
      download(blob, (all ? '全部章节' : title) + '.zip')
      close()
    } catch (cause) {
      if (!signal.aborted) {
        setProgress('')
        setError((cause as Error).message)
      }
    } finally {
      active.current = null
    }
  }

  return <EditorDialog className="chapter-dialog export-dialog" title="导出文档"
    confirmLabel="关闭" onConfirm={close} onDismiss={close}>
    {() => <>
      <header className="md-editor-dialog-header">
        <h2 className="md-editor-dialog-title">导出文档</h2>
        <button className="md-editor-dialog-button" aria-label={progress ? '取消导出' : '关闭'} onClick={close}><LuX /></button>
      </header>
      {progress ? <p role="status">{progress}</p> : <>
        <button className="export-option" onClick={() => void exportFile(false, true)}>
          <LuFileText /><span>本文 Markdown<small>仅下载 .md 文件，保留原链接</small></span>
        </button>
        <button className="export-option" onClick={() => void exportFile(false)}>
          <LuFileArchive /><span>本文 ZIP<small>包含正文、站内图片和附件</small></span>
        </button>
        {chapters && chapters.length > 1 && <button className="export-option" onClick={() => void exportFile(true)}>
          <LuBookOpen /><span>整本手册 ZIP<small>包含全部 {chapters.length} 篇文档及附件，保留目录层级</small></span>
        </button>}
        {(!!article.blocks?.length || (chapters && chapters.length > 1)) &&
          <p className="chapter-hint">导出会将可见的加密块转为明文，跳过无权查看或尚未解锁的块。</p>}
        {(restricted || chapters?.some(ch => !ch.visible || ch.passwordProtected)) &&
          <p className="chapter-hint">ZIP 不设密码。受限文档重新导入后默认隐藏。</p>}
        {error && <p role="alert">{error}</p>}
      </>}
    </>}
  </EditorDialog>
}

export default function DownloadButton({ article, collapsed, disabled, ...options }: ExportOptions & {
  article?: Article; collapsed?: boolean; disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button aria-label="导出" title="导出 Markdown 或 ZIP" disabled={!article || disabled} onClick={() => setOpen(true)}>
      <LuDownload />{collapsed && '导出'}
    </button>
    {open && article && createPortal(
      <ExportDialog article={article} {...options} close={() => setOpen(false)} />, document.body,
    )}
  </>
}
