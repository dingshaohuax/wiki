import { useRef, useState } from 'react'
import { request, type Session } from '../api/wiki'
import CodeField from './CodeField'
import Dialog from './Dialog'

export default function PasswordDialog({ session, close, onSaved }: {
  session: Session; close: () => void; onSaved: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [needsCode, setNeedsCode] = useState(session.passwordNeedsCode)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit() {
    const length = Array.from(password).length
    if (length < 15 || length > 128 || !password.trim()) return setError('请输入 15 至 128 个字符的密码，不能全为空格。')
    if (password !== confirm) return setError('两次输入的密码不一致。')
    setBusy(true)
    setError('')
    try {
      await request('/api/auth/password', 'PUT', { password, code: needsCode ? code : undefined })
      onSaved()
    } catch (e) {
      // 打开弹窗后，登录时的邮箱验证可能已过期。
      if ((e as { status?: number }).status === 403) setNeedsCode(true)
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog className="modal password-form" title="账户安全"
    initialFocusRef={input} busy={busy} onDismiss={close} confirmLabel="保存密码"
    confirmDisabled={!password || !confirm || (needsCode && code.length !== 6)} onConfirm={() => void submit()}>
    <small>{session.passwordEnabled ? '默认使用密码登录，也可切换到邮箱验证码登录。' : '当前仅支持邮箱验证码登录。设置密码后，默认使用密码登录。'}</small>
    <label>新密码<input ref={input} type="password" name="password" autoComplete="new-password" required
      placeholder="15 至 128 个字符" value={password} onChange={e => setPassword(e.target.value)} /></label>
    <label>确认新密码<input type="password" name="confirm" autoComplete="new-password" required
      placeholder="再次输入新密码" value={confirm} onChange={e => setConfirm(e.target.value)} /></label>
    {needsCode && <CodeField busy={busy} code={code} onChange={setCode} onError={setError} />}
    {error ? <small role="alert">{error}</small> : <small>
      {needsCode && '请用管理员邮箱接收验证码。'}保存后，其他设备需要重新登录。
    </small>}
  </Dialog>
}
