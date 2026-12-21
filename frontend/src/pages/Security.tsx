import { useState } from 'react'
import { request, type Session } from '../api/wiki'
import { LuCheck } from 'react-icons/lu'
import CodeField from '../components/CodeField'
import SettingsNav from '../components/SettingsNav'
import './settings.css'

export default function Security({ session, onSaved }: {
  session: Session; onSaved: (session: Session) => void
}) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [needsCode, setNeedsCode] = useState(session.passwordNeedsCode)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (busy) return
    if (!password.trim()) return setError('密码不能为空。')
    if (password !== confirm) return setError('两次输入的密码不一致。')
    setBusy(true)
    setError('')
    try {
      await request('/api/auth/password', 'PUT', { password, code: needsCode ? code : undefined })
      setPassword('')
      setConfirm('')
      setCode('')
      setNeedsCode(true)
      onSaved({ ...session, passwordEnabled: true, passwordNeedsCode: true })
    } catch (e) {
      // 进入页面后，登录时的邮箱验证可能已过期。
      if ((e as { status?: number }).status === 403) setNeedsCode(true)
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <main className="wrap settings">
    <SettingsNav />
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <header>
        <h1>账户安全</h1>
        <button className="btn primary" disabled={busy || !password || !confirm || (needsCode && code.length !== 6)}>
          <LuCheck />{busy ? '保存中…' : '保存密码'}
        </button>
        {error && <p role="alert">{error}</p>}
      </header>
      <fieldset className="password-form" disabled={busy}>
        <small>
          {session.passwordEnabled ? '可用用户名和密码登录，也可使用邮箱验证码登录。' : '当前仅支持邮箱验证码登录，设置密码后可用用户名登录。'}
          <span>保存后，其他设备需要重新登录。</span>
        </small>
        <label>用户名<input readOnly name="username" autoComplete="username" value={session.username} /></label>
        <label>新密码<input type="password" name="password" autoComplete="new-password"
          placeholder="输入新密码" value={password} onChange={e => setPassword(e.target.value)} /></label>
        <label>确认密码<input type="password" name="confirm" autoComplete="new-password"
          placeholder="再次输入新密码" value={confirm} onChange={e => setConfirm(e.target.value)} /></label>
        {needsCode && <CodeField busy={busy} code={code} onChange={setCode} onError={setError} />}
        {needsCode && <small>验证码将发送至当前账户的邮箱。</small>}
      </fieldset>
    </form>
  </main>
}
