import { EditorDialog } from '@dingshaohuax/md-editor'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuBookOpen, LuDownload, LuFileArchive, LuFileText, LuX } from 'react-icons/lu'
import { request, type Article, type Book, type DocumentSummary } from '../api/wiki'

export type ExportOptions = { book?: Book; chapters?: DocumentSummary[]; restricted: boolean }

function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function ExportDialog({ article, book, chapters, restricted, close }: ExportOptions & { article: Article; close: () => void }) {
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const title = article.title.trim() || '未命名文档'

  async function zip(all: boolean) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setError('')
    setProgress('正在打包文档…')
    try {
      const { exportDocuments } = await import('./exportDocuments')
      const list = all && chapters ? chapters : [article]
      if (list.length > 1000) throw new Error('一次最多导出 1,000 篇文档。')
      const articles: Article[] = []
      const encoder = new TextEncoder()
      let size = 0
      for (const item of list) {
        signal.throwIfAborted()
        if (all) setProgress(`正在读取文档 ${articles.length + 1}/${list.length}…`)
        const doc = item.id === article.id ? article :
          await request<Article>(`/api/documents/${item.id}`, 'GET', undefined, signal)
        size += encoder.encode(doc.content).length
        if (size > 20 * 1024 * 1024) throw new Error('正文合计超过 20 MiB，请分批导出。')
        // 单篇导出包含继承的限制。整本导出时，只需将手册的限制加到各顶层文档。
        const inherited = all ? !doc.parentId && book && (!book.visible || book.passwordProtected) : restricted
        articles.push(inherited || !item.visible || item.passwordProtected ? { ...doc, visible: false } : doc)
      }
      const blob = await exportDocuments(articles, location.origin, setProgress, signal, book?.path)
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
        <button className="export-option" onClick={() => {
          download(new Blob([article.content], { type: 'text/markdown;charset=utf-8' }), title + '.md')
          close()
        }}>
          <LuFileText /><span>本文 Markdown<small>仅下载 .md 文件，保留原链接</small></span>
        </button>
        <button className="export-option" onClick={() => void zip(false)}>
          <LuFileArchive /><span>本文 ZIP<small>包含正文、站内图片和附件</small></span>
        </button>
        {chapters && chapters.length > 1 && <button className="export-option" onClick={() => void zip(true)}>
          <LuBookOpen /><span>整本手册 ZIP<small>包含全部 {chapters.length} 篇文档及附件，保留目录层级</small></span>
        </button>}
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
