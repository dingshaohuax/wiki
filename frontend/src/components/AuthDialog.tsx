import { useEffect, useRef, useState } from 'react'
import { request } from '../api/wiki'
import Dialog from './Dialog'

const codeHint = '若邮箱匹配，请查收验证码，5 分钟内有效。'

export default function AuthDialog({ admin, close }: { admin: boolean; close: () => void }) {
  const emailInput = useRef<HTMLInputElement>(null)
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

  async function submit(action: 'code' | 'login' | 'logout') {
    setBusy(true)
    setError('')
    try {
      if (action === 'logout') {
        await request('/api/auth/logout', 'POST')
        location.replace('/')
      } else if (action === 'code') {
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

  if (admin) return <Dialog title="退出登录" busy={busy} onDismiss={close}
    confirmLabel="退出登录" onConfirm={() => submit('logout')}>
    <p>确定退出登录？请先保存正在编辑的文档。</p>
    {error && <p role="alert">{error}</p>}
  </Dialog>

  return <Dialog title="管理员登录" busy={busy} onDismiss={close} initialFocusRef={emailInput}
    confirmLabel="登录" confirmDisabled={code.length !== 6 || !email.trim()} onConfirm={() => submit('login')}>
    <label>邮箱<input ref={emailInput} type="email" autoComplete="email" required maxLength={254}
      value={email} onChange={e => setEmail(e.target.value)} placeholder="输入管理员邮箱" /></label>
    <div className="code-field">
      <label>验证码<input inputMode="numeric" maxLength={6} autoComplete="one-time-code"
        value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
        placeholder="6 位验证码" /></label>
      <button className="btn" type="button" onClick={e => { if (e.currentTarget.form?.reportValidity()) void submit('code') }}
        disabled={busy || wait > 0 || !email.trim()}>
        {wait ? `${wait}s 后重发` : '获取验证码'}
      </button>
    </div>
    <small className="auth-message">
      <span aria-hidden="true">{codeHint}</span>
      <span role={error ? 'alert' : 'status'}>{error || (wait > 0 && codeHint)}</span>
    </small>
  </Dialog>
}
