import { EditorDialog } from '@dingshaohuax/md-editor'
import { useEffect, useRef, useState } from 'react'
import { request, type Book, type DocumentSummary, type Library, type Permission } from '../api/wiki'
import { PasswordField, passwordError, PermissionOptions } from './Permission'
import { resolvePlacement, type Placement } from '../pages/documentTree'

export default function PlacementDialog({ username, node, book, inherited, busy, error, onConfirm, onCancel }: {
  username: string; node: DocumentSummary; book?: Book; inherited: boolean; busy: boolean; error: string
  onConfirm: (target: Placement) => void; onCancel: () => void
}) {
  const [catalog, setCatalog] = useState<Library>()
  const [loadError, setLoadError] = useState('')
  const select = useRef<HTMLSelectElement>(null)
  // 从手册移出时，默认成为手册所在分类下的独立文档。
  const [value, setValue] = useState(String(book?.categoryId || node.categoryId || 0))
  const [access, setAccess] = useState<Permission>('hidden')
  const [password, setPassword] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    request<Library>('/api/library?username=' + encodeURIComponent(username), 'GET', undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setCatalog(result) })
      .catch(e => { if (!controller.signal.aborted) setLoadError(e.message) })
    return () => controller.abort()
  }, [username])

  const categories = catalog?.categories ?? []
  const books = catalog?.books.filter(item => item.id !== book?.id) ?? []
  const destination = resolvePlacement(node, catalog, value, inherited, access)
  const target = destination?.book
  const setting = destination?.access === 'password'
  const invalid = setting && passwordError(password)
  const names = new Map(categories.map(item => [item.id, item.name]))
  return <EditorDialog form className="chapter-dialog" title="调整文档归属" confirmLabel="移动"
    busy={busy} busyLabel="正在移动…" confirmDisabled={!destination || !!invalid || (setting && !node.passwordProtected && !password)} initialFocusRef={select}
    onConfirm={() => { if (destination) onConfirm({ ...destination, password: setting ? password : undefined }) }}
    onDismiss={onCancel}>
    <p>将「{node.title}」移动到</p>
    <select ref={select} aria-label="目标位置" value={value} disabled={busy || !catalog} onChange={e => {
      setValue(e.target.value)
      setAccess('hidden')
      setPassword('')
    }}>
      {!catalog ? <option>{loadError ? '加载失败' : '正在加载…'}</option> : <>
        <option value="0">独立文档 · 未分类</option>
        {!!categories.length && <optgroup label="独立文档 · 归入分类">
          {categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </optgroup>}
        {!!books.length && <optgroup label="加入手册">
          {books.map(item => <option key={item.id} value={'book-' + item.id}>
            {item.title}（{names.get(item.categoryId) || '未分类'} · /{item.path}）
          </option>)}
        </optgroup>}
      </>}
    </select>
    <div className="chapter-hint">
      {catalog && !book && !categories.length && !books.length && <p>请先在知识库新建分类或手册。</p>}
      {destination && !target && <p>本文将作为独立文档保存在「{destination.category?.name || '未分类'}」中。</p>}
      {target && <p>文档将放在手册目录末尾，沿用手册分类。
        {!target.visible ? '该手册已隐藏。' : target.passwordProtected ? '读者还需解锁手册。' : ''}
      </p>}
      {book && <p>原手册内的链接将失效。{!target && node.slug && '移出后将清除自定义 Slug。'}
        请保留永久链接 <code>/article/{node.id}</code>。</p>}
      {!node.visible && <p>移动后本文仍仅自己可见。</p>}
    </div>
    {destination?.access && <>
      <p>原手册或上级文档的访问限制将失效。请选择移动后的权限。{node.passwordProtected && !setting && '此选择将清除本文原有密码。'}</p>
      <PermissionOptions moving choice={access} onChange={setAccess} busy={busy}
        inherited={!!target && (!target.visible || target.passwordProtected)} />
      {setting && <PasswordField value={password} onChange={setPassword} busy={busy} invalid={!!invalid} keep={node.passwordProtected} />}
    </>}
    {(invalid || error || loadError) && <p role="alert">{invalid || error || loadError}</p>}
  </EditorDialog>
}
