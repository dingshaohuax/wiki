import { EditorDialog } from '@dingshaohuax/md-editor'
import { useLayoutEffect, useRef, useState } from 'react'
import { LuFiles, LuLink2 } from 'react-icons/lu'
import type { DocumentNode } from '../api/wiki'
import type { duplicateContent } from './duplicateDocument'
import { normalizeSlug } from '../pages/documentTree'

export type DocumentAction = { type: 'delete' | 'slug'; node: DocumentNode }
  | { type: 'duplicate'; node: DocumentNode; draft: ReturnType<typeof duplicateContent> }

export default function DocumentDialog({ action, base, busy, error, onConfirm, onCancel }: {
  action: DocumentAction; base: string; busy: boolean; error: string
  onConfirm: (slug: string) => void; onCancel: () => void
}) {
  const { node, type } = action
  const deleting = type === 'delete'
  const nested = node.children.length > 0
  const confirmLabel = deleting ? (nested ? '一起删除' : '确认删除') : '保存'
  const input = useRef<HTMLInputElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const [value, setValue] = useState(node.slug ?? '')
  const slug = normalizeSlug(value)
  useLayoutEffect(() => {
    if (type === 'slug') input.current?.select()
    else cancel.current?.focus()
  }, [type, nested])

  if (action.type === 'duplicate') {
    const { assetCount, externalCount } = action.draft
    return <EditorDialog form className="chapter-dialog" title="创建副本" confirmLabel="创建副本"
      aria-describedby="chapter-hint" initialFocusRef={cancel} busy={busy}
      onConfirm={() => onConfirm('')} onDismiss={onCancel}>
      {() => <>
        <h2 className="md-editor-dialog-title">创建副本</h2>
        <div id="chapter-hint" className="duplicate-hint">
          <div>
            <p>{node.bookId ? `在「${node.title}」之后创建同级副本` : `复制「${node.title}」并保留分类`}，<strong>默认隐藏</strong>。</p>
            <p className="chapter-hint">不复制子文档、评论、密码和自定义路径。</p>
          </div>
          {assetCount > 0 && <div>
            <p><LuFiles aria-hidden="true" /><strong>{assetCount} 项站内资源</strong></p>
            <p className="chapter-hint">本人的资源跟随副本权限，仍共用云端文件。其他作者的资源保留原链接，访问权限由来源文档决定。</p>
          </div>}
          {externalCount > 0 && <div>
            <p><LuLink2 aria-hidden="true" /><strong>{externalCount} 项资源保留原链接</strong></p>
            <p className="chapter-hint">原链接失效后，副本也无法访问。外链可另行转存。</p>
          </div>}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="asset-copy-buttons">
          <button type="button" className="btn" ref={cancel} disabled={busy} onClick={onCancel}>取消</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? '正在创建…' : '创建副本'}
          </button>
        </div>
      </>}
    </EditorDialog>
  }

  return <EditorDialog form className="chapter-dialog" title={deleting ? '删除文档' : node.title}
    aria-describedby="chapter-hint" busy={busy} busyLabel={deleting ? '正在删除…' : '正在保存…'}
    confirmLabel={confirmLabel} destructive={deleting}
    onConfirm={() => onConfirm(slug)} onDismiss={onCancel} cancelRef={cancel}
    initialFocusRef={type === 'slug' ? input : cancel}>
    {deleting ? <div id="chapter-hint">
      <p>{nested ? '当前文档下存在子文档，是否一起删除？' : `确定删除「${node.title}」吗？`}</p>
      <p className="chapter-hint">{nested ? `删除后，「${node.title}」及其全部子文档无法恢复。` : '删除后无法恢复。'}</p>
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
