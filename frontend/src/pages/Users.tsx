import { useEffect, useRef, useState } from 'react'
import SettingsNav from '../components/SettingsNav'
import { Link, useLocation } from 'react-router'
import { LuHardDrive, LuRefreshCw } from 'react-icons/lu'
import { bytes } from '../api/storage'
import { request } from '../api/wiki'
import Dialog from '../components/Dialog'
import './members.css'

type User = {
  id: number; username: string; email: string; disabled: boolean; createdAt: string; isAdmin: boolean
  storageLimitMB?: number | null
}
type UserList = { users: User[]; defaultLimitMB: number }
const endpoint = '/api/admin/users'

export default function Users() {
  const { state } = useLocation()
  const [data, setData] = useState<UserList>()
  const [selected, setSelected] = useState<User>()
  const [limitTarget, setLimitTarget] = useState<User | 'default'>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)

  function load() {
    setError('')
    request<UserList>(endpoint).then(setData).catch(e => setError(e.message))
  }
  useEffect(load, [])

  function updateUser(user: User) {
    setData(list => list && { ...list, users: list.users.map(item => item.id === user.id ? user : item) })
  }

  async function toggle(user: User) {
    setBusy(true)
    setError('')
    try {
      const disabled = !user.disabled
      await request(endpoint + '/' + user.id, 'PUT', { disabled })
      updateUser({ ...user, disabled })
      setSelected(undefined)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <main className="wrap members">
    <SettingsNav />
    <h1>用户管理</h1>
    <p>在<Link className="back-link" to="/admin/settings" state={state}>站点设置</Link>中管理注册与审核。停用账户会让用户退出登录，已保存的手册和附件将保留。</p>
    {!data ? error
      ? <p role="alert">{error} <button className="btn" onClick={load}>重试</button></p>
      : <p role="status">正在读取用户…</p>
      : <>
        <section className="members-limit">
          <div>
            <h2><LuHardDrive />默认存储空间 · {data.defaultLimitMB} MB</h2>
            <p>新成员默认使用此额度。站长空间不限，其他成员可单独调整。</p>
          </div>
          <button className="btn" onClick={() => setLimitTarget('default')}>调整默认额度</button>
        </section>
        <ul>
          {data.users.map(user => <li key={user.id}>
            <div>
              <strong>{user.username}</strong><span>#{user.id}</span>
              <span>{user.isAdmin ? '管理员' : user.disabled ? '已停用' : '正常'}</span>
              <p>{user.email}</p>
            </div>
            <time dateTime={user.createdAt}>{new Date(user.createdAt).toLocaleDateString('zh-CN')} 加入</time>
            <StorageUsage user={user} defaultLimitMB={data.defaultLimitMB} />
            {!user.isAdmin && <div className="member-actions">
              <button className="btn" aria-label={'调整 ' + user.username + ' 的额度'}
                onClick={() => setLimitTarget(user)}>调整额度</button>
              <button className="btn" aria-label={(user.disabled ? '启用' : '停用') + user.username}
                onClick={() => setSelected(user)}>{user.disabled ? '启用' : '停用'}</button>
            </div>}
          </li>)}
        </ul>
        {limitTarget && <LimitDialog target={limitTarget} defaultLimitMB={data.defaultLimitMB}
          dismiss={() => setLimitTarget(undefined)} saved={limitMB => {
            if (limitTarget === 'default') setData({ ...data, defaultLimitMB: limitMB })
            else updateUser({ ...limitTarget, storageLimitMB: limitMB || null })
            setLimitTarget(undefined)
          }} />}
      </>}
    {selected && <Dialog title={selected.disabled ? '启用账户' : '停用账户'} busy={busy}
      cancelRef={cancel} initialFocusRef={cancel} onDismiss={() => { setSelected(undefined); setError('') }}
      confirmLabel={selected.disabled ? '确认启用' : '确认停用'} onConfirm={() => toggle(selected)}>
      <p>确定{selected.disabled ? '启用' : '停用'} <bdi>{selected.email}</bdi> 的账户吗？</p>
      {error && <p role="alert">{error}</p>}
    </Dialog>}
  </main>
}

// 仅在站长查看某个用户的用量时列举该目录，避免打开列表就扫描整个存储空间。
function StorageUsage({ user, defaultLimitMB }: { user: User; defaultLimitMB: number }) {
  const [usage, setUsage] = useState<{ configured: boolean; usedBytes: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const limit = user.isAdmin ? 0 : user.storageLimitMB ?? defaultLimitMB

  async function check() {
    setBusy(true)
    setError('')
    try {
      setUsage(await request(endpoint + '/' + user.id + '/storage'))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <div className="member-storage" aria-live="polite">
    {limit ? (user.storageLimitMB ? '单独设置 ' : '默认 ') + limit + ' MB' : '不限容量'}
    <div>
      {usage && !busy && !error && <b className={limit && usage.usedBytes >= limit * 1_000_000 ? 'full' : ''}>
        {usage.configured ? '已用 ' + bytes(usage.usedBytes) : '未配置存储'}
      </b>}
      <button disabled={busy} onClick={check} aria-label={(usage ? '刷新 ' : '查看 ') + user.username + ' 的存储用量'}>
        {busy ? '正在查询…' : error ? '重新查询' : usage ? <LuRefreshCw /> : '查看用量'}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}

function LimitDialog({ target, defaultLimitMB, dismiss, saved }: {
  target: User | 'default'; defaultLimitMB: number; dismiss: () => void; saved: (limitMB: number) => void
}) {
  const user = target === 'default' ? undefined : target
  const current = user ? user.storageLimitMB ?? 0 : defaultLimitMB
  const [value, setValue] = useState(current ? String(current) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)

  async function submit() {
    const limitMB = Number(value)
    setBusy(true)
    setError('')
    try {
      await request((user ? endpoint + '/' + user.id : '/api/admin') + '/storage-limit', 'PUT', { limitMB })
      saved(limitMB)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title={user ? '调整个人存储额度' : '调整默认存储额度'} busy={busy} initialFocusRef={input}
    onConfirm={submit} onDismiss={dismiss} confirmDisabled={Number(value) === current} confirmLabel="保存">
    {user ? <p>为 <bdi>{user.username}</bdi> 单独设置额度，留空则跟随默认值（{defaultLimitMB} MB）。</p>
      : <p>仅影响新成员和使用默认额度的成员，已单独设置的额度保持不变。</p>}
    <label>存储上限（MB）
      <input type="number" min={1} max={1_000_000} required={!user} ref={input} disabled={busy} value={value}
        placeholder={user ? '跟随默认值' : undefined} onChange={e => setValue(e.target.value)} />
    </label>
    {user && current > 0 && <button className="back-link" type="button" disabled={!value || busy}
      onClick={() => setValue('')}>恢复默认额度</button>}
    <small>调低额度不会删除已有文件。空间不足时，仅限制新增上传。</small>
    {error && <p role="alert">{error}</p>}
  </Dialog>
}
