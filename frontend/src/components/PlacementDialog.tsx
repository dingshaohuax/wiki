import { EditorDialog } from '@dingshaohuax/md-editor'
import { useEffect, useMemo, useRef, useState } from 'react'
import { LuBookOpen, LuCheck, LuChevronRight, LuFileText, LuFolder, LuInbox, LuSearch, LuX } from 'react-icons/lu'
import { request, type Book, type DocumentSummary, type Library, type Permission } from '../api/wiki'
import { PasswordField, passwordError, PermissionOptions } from './Permission'
import { placementGroups } from '../pages/catalog'
import { resolvePlacement, type Placement } from '../pages/documentTree'
import './placement.css'

function LocationPicker({ catalog, titleCounts, current, value, onChange, busy }: {
  catalog: Library; titleCounts: Map<string, number>; current: string; value: string
  onChange: (value: string) => void; busy: boolean
}) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<number[]>([])
  const list = useRef<HTMLDivElement>(null)
  const groups = useMemo(() => placementGroups(catalog, query), [catalog, query])
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [])

  function option(id: string, name: string, book?: Book) {
    const here = id === current
    const Icon = book ? LuBookOpen : id === '0' ? LuInbox : LuFolder
    return <label className="placement-option" title={book ? name + ' · /' + book.path : name}>
      <input type="radio" name="placement" value={id} checked={id === value} disabled={here || busy}
        aria-current={here ? 'location' : undefined} onChange={() => onChange(id)} />
      <Icon aria-hidden="true" />
      <span>{name}{book && titleCounts.get(name) !== 1 && <small> /{book.path}</small>}</span>
      {here ? <small>当前位置</small> : id === value && <LuCheck aria-hidden="true" />}
    </label>
  }

  return <>
    <label className="placement-search">
      <LuSearch aria-hidden="true" />
      <input type="search" aria-label="搜索分类或手册" placeholder="搜索分类或手册" autoComplete="off"
        disabled={busy} value={query} onChange={e => {
          list.current?.scrollTo(0, 0)
          setQuery(e.target.value)
          setCollapsed([])
          onChange('')
        }} onKeyDown={e => {
          if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'ArrowDown')) return
          e.preventDefault()
          list.current?.querySelector<HTMLInputElement>('input:enabled')?.focus()
        }} />
    </label>
    <div ref={list} className="placement-list" role="group" aria-label="目标位置">
      {!groups.length && <p role="status">没有匹配的分类或手册</p>}
      {groups.map(({ id, name, books }) => {
        const expanded = !collapsed.includes(id)
        return <div key={id}>
          <div className="placement-row">
            {!!books.length && <button type="button" className="placement-toggle" disabled={busy}
              aria-expanded={expanded} aria-label={(expanded ? '收起' : '展开') + name + '下的手册'}
              onClick={() => {
                setCollapsed(expanded ? [...collapsed, id] : collapsed.filter(key => key !== id))
                if (expanded && books.some(b => 'book-' + b.id === value)) onChange('')
              }}><LuChevronRight aria-hidden="true" /></button>}
            {option(String(id), name)}
          </div>
          {expanded && !!books.length && <div className="placement-books" role="group" aria-label={name + '下的手册'}>
            {books.map(b => <div className="placement-row" key={b.id}>{option('book-' + b.id, b.title, b)}</div>)}
          </div>}
        </div>
      })}
    </div>
  </>
}

export default function PlacementDialog({ username, node, book, inherited, busy, error, onClearError, onConfirm, onCancel }: {
  username: string; node: DocumentSummary; book?: Book; inherited: boolean; busy: boolean; error: string
  onClearError: () => void; onConfirm: (target: Placement) => void; onCancel: () => void
}) {
  const [catalog, setCatalog] = useState<Library>()
  const [loadError, setLoadError] = useState('')
  const current = node.bookId ? 'book-' + node.bookId : String(node.categoryId ?? 0)
  const [value, setValue] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const selectedPermission = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [access, setAccess] = useState<Permission>('hidden')
  const [password, setPassword] = useState('')
  useEffect(() => {
    if (reviewing) selectedPermission.current?.focus()
    else body.current?.querySelector<HTMLInputElement>('input:checked')?.focus()
  }, [reviewing])
  useEffect(() => {
    const controller = new AbortController()
    request<Library>('/api/library?username=' + encodeURIComponent(username), 'GET', undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setCatalog(result) })
      .catch(e => { if (!controller.signal.aborted) setLoadError(e.message) })
    return () => controller.abort()
  }, [username])

  const titleCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { title } of catalog?.books ?? []) counts.set(title, (counts.get(title) ?? 0) + 1)
    return counts
  }, [catalog])
  const empty = catalog && !catalog.categories.length && !catalog.books.length && !book
  const destination = resolvePlacement(node, catalog, value, inherited, access)
  const target = destination?.book
  const targetName = target && titleCounts.get(target.title) !== 1 ? target.title + ' /' + target.path : target?.title
  const needsReview = inherited && node.visible && !reviewing
  const setting = reviewing && destination?.access === 'password'
  const invalid = setting && passwordError(password)
  const disabled = !destination || !!invalid || (setting && !node.passwordProtected && !password)
  const title = reviewing ? '确认移动后的权限' : '移动文档'
  const confirmLabel = busy ? '正在移动…' : needsReview ? '下一步' : '移动到此处'

  // 短屏上新出现的密码框或错误提示可能在可视范围下方。
  useEffect(() => {
    if (body.current && (setting || invalid || error)) body.current.scrollTop = body.current.scrollHeight
  }, [setting, invalid, error])

  function selectDestination(next: string) {
    setValue(next)
    setAccess('hidden')
    setPassword('')
    if (error) onClearError()
  }

  return <EditorDialog form className="chapter-dialog placement-dialog" title={title} confirmLabel={confirmLabel}
    busy={busy} confirmDisabled={disabled} aria-describedby="placement-document"
    onConfirm={() => {
      if (!destination) return
      if (needsReview) return setReviewing(true)
      onConfirm({ ...destination, password: setting ? password : undefined })
    }}
    onDismiss={onCancel}>
    {() => <>
      <header className="placement-header">
        <h2>{title}</h2>
        <button type="button" className="icon-btn" aria-label="关闭" disabled={busy} onClick={onCancel}><LuX /></button>
        <p id="placement-document" title={node.title}><LuFileText aria-hidden="true" /><span>{node.title}</span></p>
      </header>
      <div className="placement-body" ref={body}>
        {!catalog && !loadError && <p role="status">正在加载…</p>}
        {empty && <p>请先在知识库新建分类或手册。</p>}
        {catalog && !empty && <>
          <div className="placement-picker" hidden={reviewing}>
            <LocationPicker catalog={catalog} titleCounts={titleCounts} current={current}
              value={value} busy={busy} onChange={selectDestination} />
          </div>
          <div className="chapter-hint" role="status">
            <p>{target ? <>将添加到「{targetName}」的目录末尾。
              {!target.visible ? '该手册已隐藏。' : target.passwordProtected ? '读者还需解锁手册。' : ''}
            </> : destination ? <>将作为独立文档保存在「{destination.category?.name || '未分类'}」中。</>
              : '选择分类可独立保存，选择手册可添加为章节。'}
            {!node.visible && '本文仍仅自己可见。'}</p>
            {book && <p>原手册内的链接将失效。{destination && !target && node.slug && '移出后将清除自定义 Slug。'}
              请保留永久链接 <code>/article/{node.id}</code>。</p>}
          </div>
        </>}
        {reviewing && <>
          <p>原手册或上级文档的访问限制将失效。{node.passwordProtected && !setting && '此选择将清除本文原有密码。'}</p>
          <PermissionOptions moving choice={access} onChange={setAccess} busy={busy}
            selected={selectedPermission} inherited={!!target && (!target.visible || target.passwordProtected)} />
          {setting && <PasswordField value={password} onChange={setPassword} busy={busy} invalid={!!invalid} keep={node.passwordProtected} />}
        </>}
        {(invalid || error || loadError) && <p role="alert">{invalid || error || loadError}</p>}
      </div>
      <footer className="placement-actions">
        <button type="button" className="btn" disabled={busy} onClick={reviewing ? () => setReviewing(false) : onCancel}>
          {reviewing ? '上一步' : '取消'}
        </button>
        <button type="submit" className="btn primary" disabled={busy || disabled}>{confirmLabel}</button>
      </footer>
    </>}
  </EditorDialog>
}
