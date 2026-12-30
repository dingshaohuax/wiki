import { createContext, use, useEffect, useRef, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import Editor, { EditorDialog, type CustomBlockDefinition, type CustomBlockRenderProps } from '@dingshaohuax/md-editor'
import { LuCheck, LuChevronDown, LuEyeOff, LuLockKeyhole, LuSearch, LuTrash2, LuUsers, LuX } from 'react-icons/lu'
import { request, type Article, type BlockUser, type DocumentBlock } from '../api/wiki'
import { blockIds, loadBlocks, secretBlock, visualBlockMarkdown } from '../api/blocks'
import { uploadFile } from '../api/upload'
import { PasswordField, passwordError } from './Permission'
import { renderUploadError } from './StorageNotice'
import './document-block.css'

type BlockContext = {
  article: Article
  reveal: (article: Article) => void
  update?: (id: string, changes: Partial<DocumentBlock>) => void
}

const BlockContext = createContext<BlockContext | null>(null)

function newBlockId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  // 局域网 HTTP 下没有 randomUUID。
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

const customBlocks: CustomBlockDefinition[] = [{
  ...secretBlock,
  label: '加密块',
  icon: <LuLockKeyhole />,
  create: newBlockId,
  render: props => <Block {...props} />,
  focusOnInsert: root => root.querySelector<HTMLElement>('.md-editor-content[contenteditable=true]')?.focus(),
}]

type DocumentEditorProps = BlockContext & Omit<ComponentProps<typeof Editor>, 'defaultValue' | 'editable' | 'customBlocks' | 'scrollMode'> & {
  onInvalidBlocks?: () => void
}

export function DocumentEditor({ article, reveal, update, onCreate, onInvalidBlocks, ...props }: DocumentEditorProps) {
  const [initial] = useState(() => visualBlockMarkdown(article.content))
  const [missingBlock, setMissingBlock] = useState(false)
  useEffect(() => {
    if (missingBlock && update) onInvalidBlocks?.()
  }, [missingBlock, update, onInvalidBlocks])

  return <BlockContext value={{ article, reveal, update }}>
    <Editor {...props} customBlocks={customBlocks} defaultValue={initial} editable={!!update && !missingBlock} scrollMode="page"
      onCreate={event => {
        onCreate?.(event)
        // 源码中的注释或代码围栏可能包住引用，防止下一次编辑将未解析的块当作删除。
        if (!onInvalidBlocks || !initial.includes(':::secret{')) return
        const missing = new Set(blockIds(initial))
        event.editor.state.doc.forEach(node => {
          if (node.type.name === 'customBlock' && node.attrs.kind === secretBlock.name) missing.delete(node.attrs.id)
        })
        setMissingBlock(missing.size > 0)
      }} />
  </BlockContext>
}

const choices = {
  hidden: { label: '仅自己可见', hint: '其他读者看不到此块', Icon: LuEyeOff },
  password: { label: '密码访问', hint: '读者输入密码后可见', Icon: LuLockKeyhole },
  users: { label: '指定用户可见', hint: '选中的用户登录后可见', Icon: LuUsers },
}

function UserPicker({ selected, change }: { selected: BlockUser[]; change: (users: BlockUser[]) => void }) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<BlockUser[]>([])
  const [status, setStatus] = useState('')
  const term = query.trim().replace(/^@/, '')
  useEffect(() => {
    setResult([])
    setStatus(term ? '正在查找…' : '')
    if (!term) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const { users } = await request<{ users: BlockUser[] }>(`/api/block-users?q=${encodeURIComponent(term)}`, 'GET', undefined, controller.signal)
        if (controller.signal.aborted) return
        setResult(users)
        setStatus(users.length ? '' : '没有匹配的用户')
      } catch (e) {
        if (!controller.signal.aborted) setStatus((e as Error).message)
      }
    }, 200)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [term])
  function toggle(user: BlockUser, added: boolean) {
    change(added ? selected.filter(u => u.id !== user.id) : [...selected, user])
  }
  return <div className="block-users">
    {!!selected.length && <div className="block-chips">
      {selected.map(u => <button key={u.id} type="button" aria-label={`移除 @${u.username}`} onClick={() => toggle(u, true)}>
        @{u.username}<LuX />
      </button>)}
    </div>}
    <label><LuSearch /><input type="search" maxLength={32} placeholder="按用户名搜索，可多选" aria-label="搜索用户名"
      autoComplete="off" value={query} onChange={e => setQuery(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} /></label>
    {status && <small role="status">{status}</small>}
    {!!result.length && <div className="block-matches">
      {result.map(user => {
        const added = selected.some(u => u.id === user.id)
        return <button key={user.id} type="button" aria-pressed={added} onClick={() => toggle(user, added)}>
          <span>{user.nickname}</span><small>@{user.username}</small>{added && <LuCheck />}
        </button>
      })}
    </div>}
  </div>
}

function BlockSettings({ block, close, save }: {
  block: DocumentBlock; close: () => void; save: (changes: Partial<DocumentBlock>) => void
}) {
  const [mode, setMode] = useState(block.permission)
  const [password, setPassword] = useState('')
  const [users, setUsers] = useState(block.users ?? [])
  const keep = block.permission === 'password'
  const invalid = mode === 'password' && passwordError(password)
  return <EditorDialog form className="chapter-dialog block-dialog" title="加密块权限" confirmLabel="确定"
    confirmDisabled={!!invalid || (mode === 'password' && !keep && !password) || (mode === 'users' && !users.length)}
    onDismiss={close} onConfirm={() => save({
      permission: mode, password: mode === 'password' ? password || block.password : undefined,
      users: mode === 'users' ? users : undefined,
    })}>
    <div className="permission-options" role="radiogroup" aria-label="加密块访问权限">
      {(Object.keys(choices) as DocumentBlock['permission'][]).map(value => {
        const { Icon, label, hint } = choices[value]
        return <label key={value}><Icon /><span>{label}<small>{hint}</small></span>
          <input type="radio" name="block-permission" checked={mode === value} onChange={() => setMode(value)} />
        </label>
      })}
    </div>
    {mode === 'password' && <PasswordField value={password} onChange={setPassword} invalid={!!invalid} keep={keep} busy={false} />}
    {invalid && <p role="alert">{invalid}</p>}
    {mode === 'users' && <UserPicker selected={users} change={setUsers} />}
    <p className="chapter-hint">读者需先有本文的阅读权限。图片和附件沿用文档权限，获得链接的文档读者可以直接访问。</p>
  </EditorDialog>
}

function LockedBlock({ article, id, reveal }: Pick<BlockContext, 'article' | 'reveal'> & { id: string }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function unlock() {
    if (busy || !password) return
    setBusy(true)
    setError('')
    try {
      await request(`/api/documents/${article.id}/blocks/${id}/unlock`, 'POST', { password })
      const next = await loadBlocks(article)
      const content = next.blocks?.find(b => b.id === id)?.content
      if (content === undefined) throw new Error('暂时无法查看，请刷新后重试。')
      reveal(next)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return <form className="wiki-block block-unlock" onSubmit={e => { e.preventDefault(); void unlock() }}>
    <div className="block-title"><LuLockKeyhole />加密块</div>
    <PasswordField value={password} onChange={value => { setPassword(value); setError('') }} invalid={!!error} busy={busy} unlock />
    <button className="btn primary" disabled={!password || busy}>{busy ? '验证中…' : '解锁'}</button>
    {error && <div role="alert">{error}</div>}
  </form>
}

function Block({ id, remove, theme, editable }: CustomBlockRenderProps) {
  const ctx = use(BlockContext)
  const [dialog, setDialog] = useState<'access' | 'remove'>()
  const initial = useRef<{ raw: string; rendered: string }>(null)
  const block = ctx?.article.blocks?.find(b => b.id === id)
  if (!ctx || !block) return null
  const { article } = ctx
  const update = editable ? ctx.update : undefined
  const content = block.content
  if (content === undefined) return <LockedBlock article={article} id={id} reveal={ctx.reveal} />
  const { Icon, label } = choices[block.permission]
  const close = () => setDialog(undefined)
  return <section className="wiki-block" aria-label="加密块">
    <div className="block-bar">
      <div className="block-title"><LuLockKeyhole />加密块</div>
      {update ? <>
        <button type="button" className="block-access" aria-label={`加密块权限，${label}`} aria-haspopup="dialog" onClick={() => setDialog('access')}>
          <Icon />{label}{block.permission === 'users' && `（${block.users?.length}）`}<LuChevronDown />
        </button>
        <button type="button" className="block-remove" title="删除加密块" aria-label="删除加密块" onClick={() => setDialog('remove')}><LuTrash2 /></button>
      </> : <span>{block.permission === 'password' ? '已解锁' : label}</span>}
    </div>
    <Editor theme={theme} scrollMode="page" editable={!!update} defaultValue={content}
      onCreate={({ editor }) => {
        initial.current = { raw: content, rendered: editor.getMarkdown() }
        editor.view.dom.setAttribute('aria-label', '加密块正文')
      }}
      onUpdate={({ editor }) => {
        if (!update || !editor.isEditable) return
        const markdown = editor.getMarkdown()
        const original = initial.current
        update(id, { content: original?.rendered === markdown ? original.raw : markdown })
      }}
      onUpload={update && ((file, signal) => uploadFile(article.id, file, signal))}
      renderUploadError={renderUploadError} />
    {update && dialog && createPortal(dialog === 'access'
      ? <BlockSettings block={block} close={close} save={changes => { update(id, changes); close() }} />
      : <EditorDialog className="chapter-dialog block-dialog" title="删除加密块" confirmLabel="删除"
          onDismiss={close} onConfirm={() => { close(); remove() }}>
          <p>此块及其中的内容将从文档中移除。</p>
        </EditorDialog>, document.body)}
  </section>
}
