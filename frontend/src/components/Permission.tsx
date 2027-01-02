import { EditorDialog } from '@dingshaohuax/md-editor'
import { useRef, useState, type ReactNode, type Ref } from 'react'
import type { IconType } from 'react-icons'
import { LuChevronDown, LuEye, LuEyeOff, LuGlobe, LuLockKeyhole } from 'react-icons/lu'
import type { Permission } from '../api/wiki'
import './permission.css'

const scopes = { book: '手册', document: '文档' }
const options = {
  public: { label: '公开', Icon: LuGlobe, hint: '读者可以直接阅读' },
  password: { label: '密码访问', Icon: LuLockKeyhole, hint: '读者输入密码后才能阅读' },
  hidden: { label: '隐藏', Icon: LuEyeOff, hint: '仅自己可见，读者有链接也无法访问' },
}
type Target = { scope: keyof typeof scopes; permission: Permission; inherited?: string }
type FormProps = { title: string; busy: boolean; error: string }

export function BookPermissionButton({ permission, disabled, onClick }: {
  permission: Permission; disabled?: boolean; onClick: () => void
}) {
  const { Icon, label } = options[permission]
  const title = `手册权限设置（${label}）`
  return <button type="button" className="icon-btn book-permission" aria-label={title} title={title}
    aria-haspopup="dialog" disabled={disabled} onClick={onClick}>
    <Icon aria-hidden="true" />
  </button>
}

export function DocumentPermissionButton({ permission, onClick }: { permission: Permission; onClick: () => void }) {
  const { Icon, label } = options[permission]
  return <button type="button" aria-haspopup="dialog" title="文档权限设置" onClick={onClick}>
    <Icon aria-hidden="true" />{permission === 'hidden' ? '仅自己可见' : label}<LuChevronDown />
  </button>
}

export function passwordError(value: string) {
  if (value && !value.trim()) return '密码不能全是空格'
  return new TextEncoder().encode(value).length > 72 ? '密码不能超过 72 个字节' : ''
}

export function PasswordField({ value, onChange, busy, invalid, keep, unlock }: {
  value: string; onChange: (value: string) => void; busy: boolean; invalid: boolean; keep?: boolean; unlock?: boolean
}) {
  const [show, setShow] = useState(false)
  const toggle = show ? '隐藏密码' : '显示密码'
  return <div className="permission-password">
    <input type={show ? 'text' : 'password'} autoComplete={unlock ? 'current-password' : 'new-password'}
      aria-label="访问密码" aria-invalid={invalid} required={!keep} readOnly={busy} spellCheck={false} autoCapitalize="none"
      placeholder={unlock ? '请输入访问密码' : keep ? '输入新密码，留空保留原密码' : '设置访问密码'}
      value={value} onChange={event => onChange(event.target.value)} />
    <button className="icon-btn" type="button" disabled={busy} title={toggle} aria-label={toggle} onClick={() => setShow(!show)}>
      {show ? <LuEyeOff aria-hidden="true" /> : <LuEye aria-hidden="true" />}
    </button>
  </div>
}

export function PermissionSegments<T extends string>({ name, label, choices, choice, onChange, selected, busy, children }: {
  name: string; label: string; choices: Record<T, { Icon: IconType; label: string; hint: string }>
  choice: T; onChange: (value: T) => void; selected: Ref<HTMLInputElement>; busy?: boolean; children?: ReactNode
}) {
  const { Icon, hint } = choices[choice]
  return <>
    <div className="permission-segments" role="radiogroup" aria-label={label}>
      {(Object.keys(choices) as T[]).map(value => {
        const { Icon, label } = choices[value]
        return <label key={value}>
          <input type="radio" name={name} value={value} checked={choice === value} disabled={busy}
            ref={choice === value ? selected : undefined} onChange={() => onChange(value)} />
          <Icon aria-hidden="true" />{label}
        </label>
      })}
    </div>
    <div className="permission-details">
      <p role="status"><Icon aria-hidden="true" />{hint}</p>
      {children}
    </div>
  </>
}

export function PermissionOptions({ choice, onChange, busy, inherited, selected, moving }: {
  choice: Permission; onChange: (value: Permission) => void; busy: boolean; inherited: boolean
  selected?: Ref<HTMLInputElement>; moving?: boolean
}) {
  const modes: Permission[] = moving ? ['hidden', 'password', 'public'] : ['public', 'password', 'hidden']
  return <div className="permission-options" role="radiogroup" aria-label={moving ? '移动后的访问权限' : '访问权限'}>
    {modes.map(mode => {
      const { Icon, label, hint } = options[mode]
      return <label key={mode}>
        <Icon aria-hidden="true" />
        <span>{label}<small>{inherited && mode === 'public' ? '沿用上级权限，不单独设限' : hint}</small></span>
        <input type="radio" name="permission" value={mode} checked={choice === mode} disabled={busy}
          ref={choice === mode ? selected : undefined} onChange={() => onChange(mode)} />
      </label>
    })}
  </div>
}

export function PermissionDialog({ scope, title, permission, inherited, nested, busy, error, onConfirm, onCancel }: Target & FormProps & {
  nested?: boolean; onCancel: () => void; onConfirm: (permission: Permission, password?: string) => void
}) {
  const selected = useRef<HTMLInputElement>(null)
  const [choice, setChoice] = useState(permission)
  const [password, setPassword] = useState('')
  const setting = choice === 'password'
  const keep = permission === 'password'
  const invalid = setting && passwordError(password)
  const book = scope === 'book'
  const passwordField = setting && <>
    <PasswordField value={password} onChange={setPassword} busy={busy} invalid={!!invalid} keep={keep} />
    {invalid && <p role="alert">{invalid}</p>}
  </>
  return <EditorDialog form className={book ? 'chapter-dialog book-permission-dialog' : 'chapter-dialog'}
    title={book ? `手册权限设置.${title}` : '文档权限设置'} initialFocusRef={selected}
    aria-describedby={book ? undefined : 'permission-target'} busy={busy} busyLabel="正在保存…" confirmLabel="保存"
    confirmDisabled={!!invalid || (setting && !keep && !password)}
    onConfirm={() => onConfirm(choice, setting && password ? password : undefined)} onDismiss={onCancel}>
    {book ? <PermissionSegments name="permission" label="访问权限" choices={options}
      choice={choice} onChange={setChoice} busy={busy} selected={selected}>
      {passwordField}
    </PermissionSegments> : <>
      <p id="permission-target">{title}</p>
      <PermissionOptions choice={choice} onChange={setChoice} busy={busy} inherited={!!inherited} selected={selected} />
      {passwordField}
    </>}
    {!invalid && error && <p role="alert">{error}</p>}
    {(inherited || nested) && <div className="chapter-hint">
      {inherited && <p>{inherited}</p>}
      {nested && <p>下级文档继承此权限，并保留各自的设置。</p>}
    </div>}
  </EditorDialog>
}

export function UnlockForm({ scope, title, busy, error, onUnlock }: FormProps & {
  scope: keyof typeof scopes; onUnlock: (password: string) => void
}) {
  const [password, setPassword] = useState('')
  const invalid = passwordError(password)
  return <form className="permission-unlock" onSubmit={event => {
    event.preventDefault()
    if (!busy && !invalid && password) onUnlock(password)
  }}>
    <LuLockKeyhole aria-hidden="true" />
    <h2>{title}</h2>
    <p>访问这{scope === 'book' ? '本手册' : '篇文档'}需要密码</p>
    <PasswordField unlock value={password} onChange={setPassword} busy={busy} invalid={!!(invalid || error)} />
    {(invalid || error) && <p role="alert">{invalid || error}</p>}
    <button className="btn primary" type="submit" disabled={busy || !password || !!invalid}>
      {busy ? '正在验证…' : '解锁' + scopes[scope]}
    </button>
  </form>
}
