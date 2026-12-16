import { useEffect, useState } from 'react'
import { request } from '../api/wiki'

type Props = {
  email?: string; usernameOnly?: boolean; hidden?: boolean; busy: boolean
  code: string; onChange: (code: string) => void; onError: (error: string) => void
}

export default function CodeField({ email, usernameOnly, hidden, busy, code, onChange, onError }: Props) {
  const [wait, setWait] = useState(0)
  const [sending, setSending] = useState(false)
  useEffect(() => {
    if (!wait) return
    const id = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(id)
  }, [wait])

  async function send() {
    setSending(true)
    onError('')
    onChange('')
    try {
      if (email !== undefined) await request('/api/auth/code', 'POST', { email: email.trim() })
      else await request(usernameOnly ? '/api/auth/password/code?usernameOnly=true' : '/api/auth/password/code', 'POST')
      setWait(60)
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setSending(false)
    }
  }

  // 切换到用户名登录时保留倒计时。
  if (hidden) return null
  return <div className="code-field">
    <label>验证码<input name="code" inputMode="numeric" maxLength={6} autoComplete="one-time-code"
      value={code} onChange={e => onChange(e.target.value.replace(/\D/g, ''))} placeholder="6 位验证码" /></label>
    <button className="btn" type="button" onClick={e => {
      if (email === undefined || e.currentTarget.form?.reportValidity()) void send()
    }} disabled={busy || sending || wait > 0 || email?.trim() === ''}>
      {wait ? `${wait}s 后重发` : '获取验证码'}
    </button>
  </div>
}
