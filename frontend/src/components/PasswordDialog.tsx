import { useRef, useState } from 'react'
import { request, type Session } from '../api/wiki'
import CodeField from './CodeField'
import Dialog from './Dialog'

export default function PasswordDialog({ session, close, onSaved }: {
  session: Session; close: () => void; onSaved: (session: Session) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const initialUsername = session.username ?? ''
  const [username, setUsername] = useState(initialUsername)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [needsCode, setNeedsCode] = useState(session.passwordNeedsCode)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const name = username.trim()
  const usernameOnly = !!name && name !== initialUsername && !password && !confirm
  const ready = usernameOnly || (!!name && !!password && !!confirm)

  async function submit() {
    if (!usernameOnly && !password.trim()) return setError('密码不能为空。')
    if (password !== confirm) return setError('两次输入的密码不一致。')
    setBusy(true)
    setError('')
    try {
      await request('/api/auth/password', 'PUT', {
        username: name, password: usernameOnly ? undefined : password, code: needsCode ? code : undefined,
      })
      onSaved({
        ...session, username: name, passwordEnabled: session.passwordEnabled || !usernameOnly, passwordNeedsCode: true,
      })
    } catch (e) {
      // 打开弹窗后，登录时的邮箱验证可能已过期。
      if ((e as { status?: number }).status === 403) setNeedsCode(true)
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog className="modal password-form" title="账户安全"
    initialFocusRef={input} busy={busy} onDismiss={close} confirmLabel="保存账户设置"
    confirmDisabled={!ready || (needsCode && code.length !== 6)} onConfirm={() => void submit()}>
    <small>
      {session.passwordEnabled ? '可用用户名和密码登录，也可使用邮箱验证码登录。' : '当前仅支持邮箱验证码登录，设置密码后可用用户名登录。'}
      <span>保存后，其他设备需要重新登录。</span>
    </small>
    <label>用户名<input ref={input} name="username" autoComplete="username" autoCapitalize="none" required
      placeholder="输入用户名" value={username} onChange={e => setUsername(e.target.value)} /></label>
    <label>新密码<input type="password" name="password" autoComplete="new-password"
      placeholder="只改用户名时可留空" value={password} onChange={e => setPassword(e.target.value)} /></label>
    <label>确认密码<input type="password" name="confirm" autoComplete="new-password"
      placeholder="再次输入新密码" value={confirm} onChange={e => setConfirm(e.target.value)} /></label>
    {needsCode && <CodeField usernameOnly={usernameOnly} busy={busy} code={code} onChange={setCode} onError={setError} />}
    {error ? <small role="alert">{error}</small> : needsCode && <small>请用管理员邮箱接收验证码。</small>}
  </Dialog>
}
