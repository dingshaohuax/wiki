import { useLayoutEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { request, usernamePattern, type Session } from '../api/wiki'
import { rememberHomeAction } from '../api/homeAction'
import CodeField from '../components/CodeField'
import { SiteBrand, useSite } from '../components/Site'
import './setup.css'

export default function Setup({ session, error }: { session?: Session; error: string }) {
  const { site } = useSite()
  const { pathname, hash } = useLocation()
  const navigate = useNavigate()
  const linkToken = pathname === '/admin/setup' ? hash.slice(1) : ''
  const [token, setToken] = useState(linkToken)

  useLayoutEffect(() => {
    if (!linkToken) return
    // 只在当前页面内存中保留初始化凭证，避免复制地址或分享页面时泄露。
    setToken(linkToken)
    void navigate(pathname, { replace: true })
  }, [pathname, linkToken, navigate])

  if (session && !session.setupRequired) return <Navigate replace to="/" />
  return <main className="setup">
    <section>
      <header className="brand"><SiteBrand icon={site?.icon} name={site?.brand ?? 'Wiki'} /></header>
      <div className="setup-body">
        <h1>创建站长账号</h1>
        {error ? <p role="alert">{error} <a href="/">返回首页</a></p>
          : !session ? <p role="status">正在检查站点状态…</p>
          : token ? <SetupForm key={token} token={token} /> : <SetupGuide />}
      </div>
    </section>
  </main>
}

function SetupGuide() {
  return <>
    <p>请打开服务器上 Wiki 启动日志中的最新初始化链接。若链接以 <code>/admin/setup#</code> 开头，请在前面加上本站地址。</p>
    <p>链接在服务启动后 30 分钟内有效。若已过期，请重启 Wiki 服务获取新链接。</p>
  </>
}

function SetupForm({ token }: { token: string }) {
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string; status?: number }>()
  const ready = !!username.trim() && !!email.trim() && code.length === 6 && !busy

  async function submit() {
    if (!ready) return
    setBusy(true)
    setError(undefined)
    try {
      await request('/api/auth/setup', 'POST', { token, username: username.trim(), email: email.trim(), code })
      rememberHomeAction('member')
      location.replace('/')
    } catch (e) {
      setError(e as Error)
      setBusy(false)
    }
  }

  if (error?.status === 403) return <><p role="alert">{error.message}</p><SetupGuide /></>
  if (error?.status === 409) return <p role="status">{error.message} <a href="/">返回首页</a></p>
  return <>
    <p>以下三项均为必填。用户名会出现在个人主页和手册地址中。</p>
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <label>用户名
        <input name="username" required maxLength={32} pattern={usernamePattern} autoComplete="username"
          autoCapitalize="none" spellCheck={false} aria-describedby="username-hint" disabled={busy}
          placeholder="输入用户名" value={username} onChange={e => {
            setUsername(e.target.value)
            setError(undefined)
          }} />
      </label>
      <small id="username-hint">2–32 位小写字母或数字，以字母开头，中间可用连字符。</small>
      <label>邮箱
        <input type="email" name="email" required maxLength={254} autoComplete="email" disabled={busy}
          placeholder="输入邮箱地址" value={email} onChange={e => {
            setEmail(e.target.value)
            setCode('')
            setError(undefined)
          }} />
      </label>
      <CodeField key={email.trim().toLowerCase()} setupToken={token} email={email} busy={busy} code={code}
        onChange={setCode} onError={(message, status) => setError({ message, status })} />
      {error?.message && <p role="alert">{error.message} {error.status === 503 && <a href="/">返回首页</a>}</p>}
      <button className="btn primary" disabled={!ready}>
        {busy ? '初始化中…' : '完成初始化'}
      </button>
    </form>
  </>
}
