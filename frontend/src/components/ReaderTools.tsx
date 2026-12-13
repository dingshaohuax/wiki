import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  LuCodeXml, LuDownload, LuEllipsis, LuEye, LuList, LuPencil, LuSave, LuUpload,
} from 'react-icons/lu'
import type { Article } from '../api/wiki'
import type { SaveState } from '../pages/useDocument'
import SaveStatus from './SaveStatus'

export type Mode = 'read' | 'write' | 'source'

type Props = {
  admin: boolean
  mode: Mode
  article?: Article
  disabled: boolean
  status?: SaveState
  error?: string
  onMode: (mode: Mode) => void
  onSave: () => void
  onImport: () => void
  outlineOpen: boolean
  onToggleOutline: () => void
  feedback: string
}

function download(article: Article) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([article.content], { type: 'text/markdown;charset=utf-8' }))
  link.download = (article.title.trim() || '未命名文档') + '.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export default function ReaderTools({ admin, mode, article, disabled, status, error, onMode, onSave, onImport,
  outlineOpen, onToggleOutline, feedback }: Props) {
  const target = document.getElementById('reader-controls')
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const viewport = matchMedia('(max-width: 540px)')
    function sync() { setCompact(viewport.matches) }
    sync()
    viewport.addEventListener('change', sync)
    return () => viewport.removeEventListener('change', sync)
  }, [])
  if (!target) return null

  const editing = admin && mode !== 'read'
  const source = mode === 'source'
  const change = editing ? '只读' : '编辑'
  const switcher = source ? '可视化' : '源码'
  const collapsed = compact && editing
  const saveDisabled = status?.state === 'saving' || (status?.state === 'error' && status.needsRefresh)
  const actions = <>
    {editing && <>
      <button aria-label="保存" title="保存" aria-keyshortcuts="Control+S Meta+S"
        disabled={disabled || saveDisabled || !article} onClick={onSave}><LuSave />{collapsed && '保存'}</button>
      <button aria-label={switcher} title={switcher} aria-pressed={source}
        disabled={disabled || !article} onClick={() => onMode(source ? 'write' : 'source')}>
        <LuCodeXml />{collapsed && switcher}
      </button>
      <button aria-label="导入" title="导入 Markdown 或 ZIP" disabled={disabled} onClick={onImport}>
        <LuUpload />{collapsed && '导入'}
      </button>
    </>}
    <button aria-label="导出" title="导出 Markdown" disabled={!article} onClick={() => article && download(article)}>
      <LuDownload />{collapsed && '导出'}
    </button>
  </>

  return createPortal(<div className="reader-tools">
    {article && !source && <button className="reader-outline-toggle" aria-controls="reader-outline"
      aria-expanded={outlineOpen} aria-label="本文目录" onClick={onToggleOutline}><LuList />目录</button>}
    {(editing || status || error || feedback) &&
      <SaveStatus key={article?.id} status={status} error={error} feedback={feedback} />}
    {!collapsed && actions}
    {admin && <button aria-label={change} title={change} disabled={disabled} onClick={() => onMode(editing ? 'read' : 'write')}>
      {editing ? <LuEye /> : <LuPencil />}
    </button>}
    {collapsed && <>
      <button aria-label="更多操作" title="更多操作" popoverTarget="reader-more"><LuEllipsis /></button>
      <div id="reader-more" className="reader-menu" role="group" aria-label="更多操作" popover="auto"
        onClickCapture={e => { if ((e.target as Element).closest('button:enabled')) e.currentTarget.hidePopover() }}>
        {actions}
      </div>
    </>}
  </div>, target)
}
