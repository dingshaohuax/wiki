import { useRef, useState } from 'react'
import { request, usernamePattern, type Session } from '../api/wiki'
import { rememberHomeAction } from '../api/homeAction'
import CodeField from './CodeField'
import Dialog from './Dialog'

type Mode = 'password' | 'email' | 'apply'

export default function AuthDialog({ session, close }: { session: Session; close: () => void }) {
  const loginInput = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<Mode>(session.passwordEnabled ? 'password' : 'email')
  const passwordMode = mode === 'password'
  const applying = mode === 'apply'
  const needsReview = applying && session.requireApproval
  const [reason, setReason] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function switchMode(next: Mode) {
    if (next === mode) return
    setMode(next)
    setPassword('')
    setCode('')
    setError('')
  }

  async function submit() {
    setBusy(true)
    setError('')
    try {
      if (session.userId) {
        await request('/api/auth/logout', 'POST')
        rememberHomeAction('guest')
        return location.replace('/')
      }
      if (applying) {
        const { pending } = await request<{ pending: boolean }>('/api/auth/apply', 'POST', {
          username: username.trim(), email: email.trim(), code, reason: needsReview ? reason.trim() : undefined,
        })
        if (pending) return setSubmitted(true)
      } else if (passwordMode) {
        await request('/api/auth/login/password', 'POST', { username: username.trim(), password })
      } else {
        await request('/api/auth/login', 'POST', { email: email.trim(), code })
      }
      rememberHomeAction('member')
      location.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (session.userId) return <Dialog title="退出登录" busy={busy} onDismiss={close}
    confirmLabel="退出登录" onConfirm={submit}>
    <p>确定退出登录？请先保存正在编辑的文档。</p>
    {error && <p role="alert">{error}</p>}
  </Dialog>

  if (submitted) return <Dialog title="注册申请已提交" onDismiss={close} confirmLabel="知道了" onConfirm={close}>
    <p role="status">请等待管理员审核。通过后，用申请时的邮箱和新验证码登录。</p>
  </Dialog>

  const ready = passwordMode ? !!username.trim() && !!password.trim()
    : !!email.trim() && code.length === 6 && (!applying || !!username.trim()) && (!needsReview || !!reason.trim())
  return <Dialog title={needsReview ? '申请注册' : applying ? '注册' : '登录'} className="modal auth-form" busy={busy} onDismiss={close} initialFocusRef={loginInput}
    confirmLabel={needsReview ? '提交申请' : applying ? '注册账号' : '登录'} confirmDisabled={!ready} onConfirm={submit}>
    {(session.passwordEnabled || session.allowRegistration) && <div className="auth-method" role="group" aria-label={session.allowRegistration ? '登录与注册' : '登录方式'}>
      {session.passwordEnabled && <button type="button" disabled={busy} aria-pressed={passwordMode} onClick={() => switchMode('password')}>账密</button>}
      <button type="button" disabled={busy} aria-pressed={mode === 'email'} onClick={() => switchMode('email')}>邮箱</button>
      {session.allowRegistration && <button type="button" disabled={busy} aria-pressed={applying} onClick={() => switchMode('apply')}>注册</button>}
    </div>}
    {(passwordMode || applying) && <label>用户名<input ref={loginInput} name="username" autoComplete="username" autoCapitalize="none"
      required spellCheck={false} maxLength={32} pattern={applying ? usernamePattern : undefined}
      aria-describedby={applying ? 'username-hint' : undefined}
      value={username} onChange={e => setUsername(e.target.value)} placeholder="输入用户名" /></label>}
    {applying && <small id="username-hint">
      2–32 位小写字母、数字或连字符，以字母开头，不能以连字符结尾。用户名用于登录和公开主页地址，可在个人资料中修改。
    </small>}
    {passwordMode ? <label>密码<input type="password" name="password" autoComplete="current-password" required
      value={password} onChange={e => setPassword(e.target.value)} placeholder="输入登录密码" /></label>
    : <label>邮箱<input ref={applying ? undefined : loginInput} type="email" name="email" autoComplete="email" required maxLength={254}
      value={email} onChange={e => setEmail(e.target.value)} placeholder="输入邮箱地址" /></label>}
    <CodeField key={applying ? 'apply' : 'login'} applying={applying} hidden={passwordMode}
      email={email} busy={busy} code={code} onChange={setCode} onError={setError} />
    {needsReview && <label><span className="description-label">理由</span>
      <textarea rows={3} name="reason" maxLength={500} aria-required="true"
        value={reason} onChange={e => setReason(e.target.value)} placeholder="请简要说明使用目的，供管理员审核（最多 500 字）" />
    </label>}
    {(error || passwordMode) && <small className="auth-message" role={error ? 'alert' : 'status'}>
      {error || '忘记用户名或密码？切换到「邮箱」用验证码登录。'}
    </small>}
  </Dialog>
}
