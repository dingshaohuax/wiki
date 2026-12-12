import { EditorDialog } from '@dingshaohuax/md-editor'
import { useLayoutEffect, useRef, useState } from 'react'
import type { DocumentNode } from '../api/wiki'
import { normalizeSlug } from '../pages/documentTree'

export type DocumentAction = { type: 'delete' | 'slug' | 'visibility'; node: DocumentNode }

export default function DocumentDialog({ action, base, busy, error, onConfirm, onCancel }: {
  action: DocumentAction; base: string; busy: boolean; error: string
  onConfirm: (slug: string) => void; onCancel: () => void
}) {
  const { node, type } = action
  const deleting = type === 'delete'
  const nested = node.children.length > 0
  const confirmLabel = deleting ? (nested ? '一起删除' : '确认删除')
    : type === 'visibility' ? (node.visible ? '确认隐藏' : '确认恢复') : '保存'
  const input = useRef<HTMLInputElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const [value, setValue] = useState(node.slug ?? '')
  const slug = normalizeSlug(value)
  useLayoutEffect(() => {
    if (type === 'slug') input.current?.select()
    else cancel.current?.focus()
  }, [type, nested])

  return <EditorDialog form className="chapter-dialog" title={deleting ? '删除文档' : node.title}
    aria-describedby="chapter-hint" busy={busy} busyLabel={deleting ? '正在删除…' : '正在保存…'}
    confirmLabel={confirmLabel}
    onConfirm={() => onConfirm(slug)} onDismiss={onCancel} cancelRef={cancel}
    initialFocusRef={type === 'slug' ? input : cancel}>
    {deleting ? <div id="chapter-hint">
      <p>{nested ? '当前文档下存在子文档，是否一起删除？' : `确定删除「${node.title}」吗？`}</p>
      <p className="chapter-hint">{nested ? `删除后，「${node.title}」及其全部子文档无法恢复。` : '删除后无法恢复。'}</p>
    </div> : type === 'visibility' ? <div id="chapter-hint">
      <p>{node.visible
        ? `隐藏后，读者即使有链接也无法查看本文${nested ? '及所有下级文档' : ''}。`
        : '取消隐藏后，只有手册已公开且所有上级文档均可见时，读者才能查看本文。'}</p>
      {nested && <p className="chapter-hint">下级文档会保留各自的可见性设置。</p>}
    </div> : <>
      <input ref={input} type="text" value={value} placeholder="例如 getting-started"
        autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy}
        aria-label="Slug" aria-describedby="chapter-hint" aria-invalid={!!error}
        onChange={e => setValue(e.target.value)} />
      <p id="chapter-hint" className="chapter-hint">最多 80 个字符，支持中文、字母、数字和中间的连字符。不能全为半角数字，留空则使用文档 ID。</p>
      <div className="chapter-preview"><span>链接预览</span><code>{base}/{slug || node.id}</code></div>
    </>}
    {error && <p role="alert">{error}</p>}
  </EditorDialog>
}
