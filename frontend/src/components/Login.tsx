import { useEffect, useState } from 'react'
import { request } from '../api/wiki'
import Dialog from './Dialog'

export default function Login({ close }: { close: () => void }) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [wait, setWait] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!wait) return
    const id = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(id)
  }, [wait])

  async function submit(send: boolean) {
    setBusy(true)
    setError('')
    try {
      if (send) {
        await request('/api/auth/code', 'POST', { email: email.trim() })
        setWait(60)
        setCode('')
      } else {
        await request('/api/auth/login', 'POST', { email: email.trim(), code })
        location.reload()
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title="管理员登录" busy={busy} close={close}>
    <form onSubmit={e => { e.preventDefault(); void submit(false) }}>
      <label>邮箱<input type="email" autoComplete="email" required maxLength={254}
        value={email} onChange={e => setEmail(e.target.value)} placeholder="输入管理员邮箱" /></label>
      <div className="code-field">
        <label>验证码<input inputMode="numeric" maxLength={6} autoComplete="one-time-code"
          value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
          placeholder="6 位验证码" /></label>
        <button className="btn" type="button" onClick={e => { if (e.currentTarget.form?.reportValidity()) void submit(true) }}
          disabled={busy || wait > 0 || !email.trim()}>
          {wait ? `${wait}s 后重发` : '获取验证码'}
        </button>
      </div>
      <small role="status" style={{ visibility: wait > 0 ? 'visible' : 'hidden' }}>
        若邮箱匹配，请查收验证码，5 分钟内有效。
      </small>
      {error && <p role="alert">{error}</p>}
      <button className="btn primary" disabled={busy || code.length !== 6 || !email.trim()}>登录</button>
    </form>
  </Dialog>
}
