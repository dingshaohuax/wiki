import { useEffect, useState } from 'react'
import { request } from '../api/wiki'

type Props = {
  email?: string; applying?: boolean; setupToken?: string; hidden?: boolean; busy: boolean
  code: string; onChange: (code: string) => void; onError: (error: string, status?: number) => void
}

export default function CodeField({ email, applying, setupToken, hidden, busy, code, onChange, onError }: Props) {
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
      if (setupToken !== undefined) await request('/api/auth/setup/code', 'POST', { token: setupToken, email: email?.trim() })
      else if (email !== undefined) await request(applying ? '/api/auth/apply/code' : '/api/auth/code', 'POST', { email: email.trim() })
      else await request('/api/auth/password/code', 'POST')
      setWait(60)
    } catch (e) {
      onError((e as Error).message, (e as { status?: number }).status)
    } finally {
      setSending(false)
    }
  }

  // 切换到用户名登录时保留倒计时。
  if (hidden) return null
  return <div className="code-field">
    <label>验证码<input name="code" inputMode="numeric" maxLength={6} autoComplete="one-time-code" required={setupToken !== undefined}
      value={code} onChange={e => onChange(e.target.value.replace(/\D/g, ''))} placeholder="6 位验证码" /></label>
    <button className="btn" type="button" onClick={e => {
      const form = e.currentTarget.form
      if (setupToken !== undefined) {
        // 发码时只校验用户名和邮箱，提交初始化表单时才要求验证码。
        const fields = form?.querySelectorAll<HTMLInputElement>('input:not([name="code"])')
        if (!fields || !Array.from(fields).every(input => input.reportValidity())) return
      } else if (email !== undefined && !form?.reportValidity()) return
      void send()
    }} disabled={busy || sending || wait > 0 || email?.trim() === ''}>
      {sending ? '发送中…' : wait ? `${wait}s 后重发` : '获取验证码'}
    </button>
  </div>
}
