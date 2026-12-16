import { useRef, useState } from 'react'
import { request, type Session } from '../api/wiki'
import CodeField from './CodeField'
import Dialog from './Dialog'

const codeHint = '验证码发送至管理员邮箱，5 分钟内有效。'

export default function AuthDialog({ session, close }: { session: Session; close: () => void }) {
  const emailInput = useRef<HTMLInputElement>(null)
  const [passwordMode, setPasswordMode] = useState(session.passwordEnabled)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function switchMode(next: boolean) {
    if (next === passwordMode) return
    setPasswordMode(next)
    setPassword('')
    setCode('')
    setError('')
  }

  async function submit(action: 'login' | 'logout') {
    setBusy(true)
    setError('')
    try {
      if (action === 'logout') {
        await request('/api/auth/logout', 'POST')
        location.replace('/')
      } else {
        if (passwordMode) await request('/api/auth/login/password', 'POST', { email: email.trim(), password })
        else await request('/api/auth/login', 'POST', { email: email.trim(), code })
        location.reload()
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (session.admin) return <Dialog title="退出登录" busy={busy} onDismiss={close}
    confirmLabel="退出登录" onConfirm={() => submit('logout')}>
    <p>确定退出登录？请先保存正在编辑的文档。</p>
    {error && <p role="alert">{error}</p>}
  </Dialog>

  const credentialReady = passwordMode ? password.length > 0 : code.length === 6
  return <Dialog title="管理员登录" className="modal auth-form" busy={busy} onDismiss={close} initialFocusRef={emailInput}
    confirmLabel="登录" confirmDisabled={!email.trim() || !credentialReady} onConfirm={() => submit('login')}>
    {session.passwordEnabled && <div className="auth-method" role="group" aria-label="登录方式">
      <button type="button" disabled={busy} aria-pressed={passwordMode} onClick={() => switchMode(true)}>密码登录</button>
      <button type="button" disabled={busy} aria-pressed={!passwordMode} onClick={() => switchMode(false)}>邮箱验证码登录</button>
    </div>}
    <label>邮箱<input ref={emailInput} type="email" name="email" autoComplete={passwordMode ? 'username' : 'email'} required maxLength={254}
      value={email} onChange={e => setEmail(e.target.value)} placeholder="输入管理员邮箱" /></label>
    {passwordMode && <label>密码<input type="password" name="password" autoComplete="current-password" required
      value={password} onChange={e => setPassword(e.target.value)} placeholder="输入登录密码" /></label>}
    <CodeField hidden={passwordMode} email={email} busy={busy} code={code} onChange={setCode} onError={setError} />
    <small className="auth-message">
      <span aria-hidden="true">{codeHint}</span>
      <span role={error ? 'alert' : 'status'}>{error || (passwordMode ? '忘记密码？可切换到邮箱验证码登录。' : codeHint)}</span>
    </small>
  </Dialog>
}
