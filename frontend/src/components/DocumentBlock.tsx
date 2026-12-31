import { createContext, memo, use, useEffect, useRef, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import Editor, { EditorDialog, type CustomBlockDefinition, type CustomContainerRenderProps } from '@dingshaohuax/md-editor'
import { LuCheck, LuChevronDown, LuEyeOff, LuInfo, LuLockKeyhole, LuSearch, LuUsers, LuX } from 'react-icons/lu'
import { request, type Article, type BlockUser, type DocumentBlock } from '../api/wiki'
import { refreshArticle, secretBlock } from '../api/blocks'
import type { RichEditor } from '../pages/readerNavigation'
import { PasswordField, passwordError } from './Permission'
import './document-block.css'

type BlockContext = {
  article: Article
  reveal: (article: Article) => void
  update?: (id: string, changes: Partial<DocumentBlock>) => void
}

const BlockContext = createContext<BlockContext | null>(null)

const customBlocks: CustomBlockDefinition[] = [{
  ...secretBlock,
  label: '加密块',
  icon: <LuLockKeyhole />,
  render: (props: CustomContainerRenderProps) => <Block {...props} />,
}]

type DocumentEditorProps = BlockContext & Omit<ComponentProps<typeof Editor>, 'defaultValue' | 'editable' | 'customBlocks' | 'scrollMode'>

export function DocumentEditor({ article, reveal, update, onCreate, ...props }: DocumentEditorProps) {
  const instance = useRef<RichEditor>(null)
  function unlock(next: Article) {
    const editor = instance.current
    if (!editor || editor.isDestroyed || editor.isEditable) return
    editor.commands.setContent(next.content, { contentType: 'markdown', emitUpdate: false })
    reveal(next)
  }

  return <BlockContext value={{ article, reveal: unlock, update }}>
    <Editor {...props} customBlocks={customBlocks} defaultValue={article.content} editable={!!update} scrollMode="page"
      onCreate={event => {
        instance.current = event.editor
        onCreate?.(event)
      }} />
  </BlockContext>
}

const choices = {
  hidden: { label: '仅自己可见', hint: '其他读者看不到这部分内容。', Icon: LuEyeOff },
  password: { label: '密码访问', hint: '读者输入正确的密码后即可查看。', Icon: LuLockKeyhole },
  users: { label: '指定用户可见', hint: '选中的用户登录后即可查看。', Icon: LuUsers },
}

function UserPicker({ selected, change }: { selected: BlockUser[]; change: (users: BlockUser[]) => void }) {
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<BlockUser[]>([])
  const [status, setStatus] = useState('')
  const term = query.trim().replace(/^@/, '')
  useEffect(() => {
    list.current?.scrollTo(0, 0)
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
  return <>
    <label className="block-user-search"><LuSearch /><input type="search" maxLength={32} placeholder="按用户名搜索，可多选" aria-label="搜索用户名"
      autoComplete="off" value={query} onChange={e => setQuery(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} /></label>
    <div className="block-users" ref={list}>
      {status && <small role="status">{status}</small>}
      {!!result.length && <div className="block-matches">
        {result.map(user => {
          const added = selected.some(u => u.id === user.id)
          return <button key={user.id} type="button" aria-pressed={added} onClick={() => toggle(user, added)}>
            <span>{user.nickname}</span><small>@{user.username}</small>{added && <LuCheck />}
          </button>
        })}
      </div>}
      {!!selected.length && <div className="block-chips">
        {selected.map(u => <button key={u.id} type="button" aria-label={`移除 @${u.username}`} onClick={() => toggle(u, true)}>
          @{u.username}<LuX />
        </button>)}
      </div>}
    </div>
  </>
}

function BlockSettings({ block, close, save }: {
  block: DocumentBlock; close: () => void; save: (changes: Partial<DocumentBlock>) => void
}) {
  const selected = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState(block.permission)
  const [password, setPassword] = useState('')
  const [users, setUsers] = useState(block.users ?? [])
  const keep = block.permission === 'password'
  const invalid = mode === 'password' && passwordError(password)
  return <EditorDialog form className="chapter-dialog block-dialog" title="加密块权限" confirmLabel="确定" initialFocusRef={selected}
    confirmDisabled={!!invalid || (mode === 'password' && !keep && !password) || (mode === 'users' && !users.length)}
    onDismiss={close} onConfirm={() => save({
      permission: mode, password: mode === 'password' ? password || block.password : undefined,
      users: mode === 'users' ? users : undefined,
    })}>
    <div className="block-permissions" role="radiogroup" aria-label="加密块访问权限">
      {(Object.keys(choices) as DocumentBlock['permission'][]).map(value => {
        const { Icon, label } = choices[value]
        return <label key={value}>
          <input type="radio" name="block-permission" value={value} checked={mode === value}
            ref={mode === value ? selected : undefined} onChange={() => setMode(value)} />
          <Icon aria-hidden="true" />{label}
        </label>
      })}
    </div>
    <div className="block-settings">
      <p role="status">{mode === 'hidden' && <LuEyeOff aria-hidden="true" />}{choices[mode].hint}</p>
      {mode === 'password' && <PasswordField value={password} onChange={setPassword} invalid={!!invalid} keep={keep} busy={false} />}
      {invalid && <p role="alert">{invalid}</p>}
      {mode === 'users' && <UserPicker selected={users} change={setUsers} />}
    </div>
    <p className="chapter-hint"><LuInfo aria-hidden="true" />读者需先有本文的阅读权限。图片和附件沿用文档权限，有链接的文档读者可直接访问。</p>
  </EditorDialog>
}

// 隔离节点视图的重复渲染，避免输入框属性变化再次触发编辑器的 DOM 监听。
const LockedBlock = memo(function LockedBlock({ article, id, reveal }: Pick<BlockContext, 'article' | 'reveal'> & { id: string }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function unlock() {
    if (busy || !password) return
    setBusy(true)
    setError('')
    try {
      await request(`/api/documents/${article.id}/blocks/${id}/unlock`, 'POST', { password })
      const next = await refreshArticle(article)
      if (!next.blocks?.some(block => block.id === id && !block.locked)) throw new Error('暂时无法查看，请刷新后重试。')
      reveal(next)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return <form className="block-unlock" contentEditable={false} onSubmit={e => { e.preventDefault(); void unlock() }}>
    <PasswordField value={password} onChange={value => { setPassword(value); setError('') }} invalid={!!error} busy={busy} unlock />
    <button className="btn primary" disabled={!password || busy}>{busy ? '验证中…' : '解锁'}</button>
    {error && <div role="alert">{error}</div>}
  </form>
})

function Block({ attrs: { id }, children, editable }: CustomContainerRenderProps) {
  const ctx = use(BlockContext)!
  const [settings, setSettings] = useState(false)
  const block = ctx.article.blocks?.find(b => b.id === id)
  const update = editable ? ctx.update : undefined
  const locked = !update && block?.locked
  const { label } = choices[block?.permission ?? 'hidden']
  const close = () => setSettings(false)
  return <section className="wiki-block" aria-label="加密块" hidden={!update && !block}>
    <div className="block-bar md-editor-tab-bar" contentEditable={false}>
      <div className="block-title"><LuLockKeyhole />加密块</div>
      {update ?
        <button type="button" className="block-access" aria-label={`加密块权限，${label}`} aria-haspopup="dialog" onClick={() => setSettings(true)}>
          {label}{block?.permission === 'users' && `（${block.users?.length}）`}<LuChevronDown />
        </button> : <span>{block?.permission === 'password' && !locked ? '已解锁' : label}</span>}
    </div>
    {locked && <LockedBlock article={ctx.article} id={id} reveal={ctx.reveal} />}
    <div className={update ? 'block-body md-editor-custom-container' : 'block-body'} aria-label="加密块正文" hidden={locked}>{children}</div>
    {update && block && settings && createPortal(
      <BlockSettings block={block} close={close} save={changes => { update(id, changes); close() }} />, document.body)}
  </section>
}
