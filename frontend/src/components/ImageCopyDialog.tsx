import { EditorDialog } from '@dingshaohuax/md-editor'
import { useRef } from 'react'
import { LuChevronRight, LuX } from 'react-icons/lu'

export type ImageConfirmation = {
  count: number
  visibilityHints: string[]
  deletedCount: number
  unmatchedCount: number
  notice: string
  convert: boolean
  finish: (choice: 'copy' | 'reference' | 'cancel') => void
}

export default function ImageCopyDialog({ count, visibilityHints, deletedCount, unmatchedCount, notice, convert, finish }: ImageConfirmation) {
  const cancelButton = useRef<HTMLButtonElement>(null)
  const cancel = () => finish('cancel')
  const cancelLabel = convert ? '取消转换' : '取消粘贴'
  const recovery = deletedCount + unmatchedCount > 0
  const title = convert ? '将引用转为本文图片' : '确认复制图片'
  const hasDetails = !convert || visibilityHints.length > 0 || recovery || !!notice
  const confirmLabel = convert ? '确认转换' : '复制'
  return <EditorDialog className="chapter-dialog" title={title} confirmLabel={confirmLabel}
    initialFocusRef={cancelButton} aria-describedby="image-copy-hint"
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
        <p id="image-copy-hint">{convert ? '转换' : '复制到本文'}后，本文的读者就能查看{count === 1 ? '这张图片' : `这 ${count} 张图片`}。</p>
        {hasDetails && <details className="image-copy-details">
          <summary><LuChevronRight aria-hidden="true" /><span>查看详情</span><span>收起详情</span></summary>
          {visibilityHints.map(hint => <p key={hint}>{hint}</p>)}
          {deletedCount > 0 && <p>有 {deletedCount} 张图片的来源文档已删除。</p>}
          {unmatchedCount > 0 && <p>{count === 1
            ? '在来源文档已保存的正文中，未找到这张图片的地址。'
            : `有 ${unmatchedCount} 张图片的地址未在对应文档的正文中找到。`}</p>}
          {recovery && <p>多吉云仍保存着原图。</p>}
          {!convert && <p>{recovery ? '保留原引用时，读者可能无法查看图片。' : '保留原引用时，图片仍跟随来源文档的权限。'}</p>}
          {notice && <p>{notice}</p>}
        </details>}
      </div>
      <div className="image-copy-buttons">
        <button className="btn" onClick={() => finish(convert ? 'cancel' : 'reference')}>
          {convert ? '取消' : '引用'}
        </button>
        <button className="btn primary" onClick={() => finish('copy')}>{confirmLabel}</button>
      </div>
    </>}
  </EditorDialog>
}
