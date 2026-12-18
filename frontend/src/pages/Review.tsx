import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { LuCheck, LuX } from 'react-icons/lu'
import { request } from '../api/wiki'
import { SiteBrand, useSite } from '../components/Site'
import './members.css'

type Application = { email: string; username: string; reason: string }
const endpoint = '/api/auth/review'

export default function Review() {
  const { hash } = useLocation()
  const { site, titleSuffix } = useSite()
  return <main className="wrap members review">
    <title>{'注册审核' + titleSuffix}</title>
    <Link className="brand" to="/recent"><SiteBrand icon={site?.icon} name={site?.brand ?? 'Wiki'} /></Link>
    <section>
      <h1>注册审核</h1>
      {hash.length > 1 ? <ApplicationForm key={hash} token={hash.slice(1)} /> : <p role="alert">请使用邮件中的完整审核链接。</p>}
    </section>
  </main>
}

function ApplicationForm({ token }: { token: string }) {
  const [application, setApplication] = useState<Application>()
  const [decision, setDecision] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    // 邮件预览可能自动打开链接，只有手动点击才提交决定。
    request<Application>(endpoint, 'POST', { token }).then(setApplication).catch(e => setError(e.message))
  }, [token])

  async function decide(approve: boolean) {
    setBusy(true)
    setError('')
    try {
      await request(endpoint, 'POST', { token, approve })
      setDecision(approve)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!application) return error
    ? <p role="alert">{error} <button className="btn" onClick={() => location.reload()}>重试</button></p>
    : <p role="status">正在读取申请…</p>
  if (decision !== undefined) return <>
    <p role="status">已{decision ? '同意' : '拒绝'} <bdi>{application.email}</bdi> 的注册申请。</p>
    <Link className="back-link" to="/recent">返回知识库</Link>
  </>
  return <>
    <dl>
      <dt>用户名</dt><dd>{application.username}</dd>
      <dt>申请邮箱</dt><dd><bdi>{application.email}</bdi></dd>
      <dt>申请理由</dt><dd>{application.reason}</dd>
    </dl>
    <p>审核链接自发出起 24 小时内有效，提交决定后失效。请勿转发。</p>
    {error && <p role="alert">{error}</p>}
    <footer>
      <button className="btn" disabled={busy} onClick={() => decide(false)}><LuX />拒绝</button>
      <button className="btn primary" disabled={busy} onClick={() => decide(true)}><LuCheck />同意注册</button>
    </footer>
  </>
}
