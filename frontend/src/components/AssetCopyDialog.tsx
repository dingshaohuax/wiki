import { EditorDialog } from '@dingshaohuax/md-editor'
import { useRef } from 'react'
import { LuChevronRight, LuX } from 'react-icons/lu'
import type { AssetKind } from './pastedAssets'

export type AssetConfirmation = {
  counts: Record<AssetKind, number>
  visibilityHints: string[]
  deletedCount: number
  unmatchedCount: number
  notice: string
  convert: boolean
  finish: (choice: 'copy' | 'reference' | 'cancel') => void
}

export default function AssetCopyDialog({ counts, visibilityHints, deletedCount, unmatchedCount, notice, convert, finish }: AssetConfirmation) {
  const cancelButton = useRef<HTMLButtonElement>(null)
  const cancel = () => finish('cancel')
  const cancelLabel = convert ? '取消转存' : '取消粘贴'
  const recovery = deletedCount + unmatchedCount > 0
  const title = convert ? '转存引用资源' : '确认复制资源'
  const summary = [
    counts.image && `${counts.image} 张图片`, counts.audio && `${counts.audio} 段音频`,
    counts.video && `${counts.video} 个视频`, counts.attachment && `${counts.attachment} 个附件`,
  ].filter(Boolean).join('、')
  const hasDetails = !convert || visibilityHints.length > 0 || recovery
  const confirmLabel = convert ? '确认转存' : '复制'
  return <EditorDialog className="chapter-dialog" title={title} confirmLabel={confirmLabel}
    initialFocusRef={cancelButton} aria-describedby="asset-copy-hint"
    onConfirm={() => finish('copy')} onDismiss={cancel}>
    {() => <>
      <header className="md-editor-dialog-header">
        <div className="md-editor-dialog-header-start">
          <h2 className="md-editor-dialog-title">{title}</h2>
        </div>
        <button type="button" className="md-editor-dialog-button" ref={cancelButton}
          aria-label={cancelLabel} title={cancelLabel} onClick={cancel}><LuX aria-hidden="true" /></button>
      </header>
      <div>
        <div id="asset-copy-hint">
          <p>{convert ? `将为 ${summary} 生成本文专用的地址。` : `本次将复制 ${summary}。`}</p>
          <p>确认{convert ? '转存' : '复制'}并保存后，即使来源文档被删除，本文读者仍能访问这些资源。</p>
          {convert && <p className="chapter-hint">只更新本文中的资源地址，云端文件仍共用。外链和普通链接保持原样。</p>}
        </div>
        {notice && <p className="chapter-hint">{notice}</p>}
        {hasDetails && <details className="asset-copy-details">
          <summary><LuChevronRight aria-hidden="true" /><span>查看详情</span><span>收起详情</span></summary>
          {visibilityHints.map(hint => <p key={hint}>{hint}</p>)}
          {deletedCount > 0 && <p>有 {deletedCount} 项资源的来源文档已删除。</p>}
          {unmatchedCount > 0 && <p>有 {unmatchedCount} 项资源的地址未在来源文档已保存的正文中找到。</p>}
          {recovery && <p>多吉云仍保存着原文件。</p>}
          {!convert && <p>{recovery ? '保留原引用时，读者可能无法访问资源。' : '保留原引用时，资源仍跟随来源文档的权限。'}</p>}
        </details>}
      </div>
      <div className="asset-copy-buttons">
        <button className="btn" onClick={() => finish(convert ? 'cancel' : 'reference')}>
          {convert ? '取消' : '引用'}
        </button>
        <button className="btn primary" onClick={() => finish('copy')}>{confirmLabel}</button>
      </div>
    </>}
  </EditorDialog>
}
