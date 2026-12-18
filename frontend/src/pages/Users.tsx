import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { LuArrowLeft } from 'react-icons/lu'
import { request } from '../api/wiki'
import Dialog from '../components/Dialog'
import './members.css'

type User = { id: number; username: string; email: string; disabled: boolean; createdAt: string; isAdmin: boolean }
const endpoint = '/api/admin/users'

export default function Users() {
  const { state } = useLocation()
  const [users, setUsers] = useState<User[]>()
  const [selected, setSelected] = useState<User>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)

  function load() {
    setError('')
    request<{ users: User[] }>(endpoint).then(data => setUsers(data.users)).catch(e => setError(e.message))
  }
  useEffect(load, [])

  async function toggle(user: User) {
    setBusy(true)
    setError('')
    try {
      const disabled = !user.disabled
      await request(endpoint + '/' + user.id, 'PUT', { disabled })
      setUsers(list => list?.map(item => item.id === user.id ? { ...item, disabled } : item))
      setSelected(undefined)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <main className="wrap members">
    <Link className="back-link" to={state?.from ?? '/recent'} state={state?.returnState}><LuArrowLeft />返回知识库</Link>
    <h1>用户管理</h1>
    <p>在<Link className="back-link" to="/admin/settings" state={state}>站点设置</Link>中管理注册与审核。停用账户会让用户退出登录，已保存的手册和附件将保留。</p>
    {!users ? error
      ? <p role="alert">{error} <button className="btn" onClick={load}>重试</button></p>
      : <p role="status">正在读取用户…</p>
      : <ul>
        {users.map(user => <li key={user.id}>
          <div>
            <strong>{user.username}</strong><span>#{user.id}</span>
            <span>{user.isAdmin ? '管理员' : user.disabled ? '已停用' : '正常'}</span>
            <p>{user.email}</p>
          </div>
          <time dateTime={user.createdAt}>{new Date(user.createdAt).toLocaleDateString('zh-CN')} 加入</time>
          {!user.isAdmin && <button className="btn" aria-label={(user.disabled ? '启用' : '停用') + user.username}
            onClick={() => setSelected(user)}>{user.disabled ? '启用' : '停用'}</button>}
        </li>)}
      </ul>}
    {selected && <Dialog title={selected.disabled ? '启用账户' : '停用账户'} busy={busy}
      cancelRef={cancel} initialFocusRef={cancel} onDismiss={() => { setSelected(undefined); setError('') }}
      confirmLabel={selected.disabled ? '确认启用' : '确认停用'} onConfirm={() => toggle(selected)}>
      <p>确定{selected.disabled ? '启用' : '停用'} <bdi>{selected.email}</bdi> 的账户吗？</p>
      {error && <p role="alert">{error}</p>}
    </Dialog>}
  </main>
}
