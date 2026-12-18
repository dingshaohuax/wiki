import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import {
  LuArrowLeft, LuChevronLeft, LuChevronRight, LuCircleCheck, LuClock3, LuDatabase, LuHistory,
  LuScanSearch, LuTrash2,
} from 'react-icons/lu'
import { request } from '../api/wiki'
import Dialog from '../components/Dialog'
import './cleanup.css'

type Settings = { enabled: boolean; readonly time: string; bucket?: string }
type Action = 'enable' | 'disable' | 'scan' | 'run'
type Run = {
  at: string; scheduled: boolean; deleted: number; freedBytes: number; skipped: number; failed: number; error?: string
}
type Status = { configured: boolean; settings: Settings; nextRun?: string; lastRun?: Run }
type FileItem = { name: string; size: number; uploadedAt: string }
type Usage = { userId: number; count: number; bytes: number }
type Scan = { bucket: string; total: number; totalBytes: number; used: number; usage: Usage[]; candidates: FileItem[] }

const endpoint = '/api/admin/cleanup'
const batchSize = 100
const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})
function date(value: string) { return beijing.format(new Date(value)) }
function bytes(size: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let unit = 0
  while (size >= 1000 && unit < units.length - 1) { size /= 1000; unit++ }
  return Number(size.toFixed(2)) + ' ' + units[unit]
}
function space(files: FileItem[]) { return bytes(files.reduce((sum, file) => sum + file.size, 0)) }
function filename(file: FileItem) {
  return file.name.startsWith('private:') ? '成员文件 · ' + file.name.slice(8, 16) : file.name.replace(/^[\w-]{22}_\d{8}-\d{6}_/, '')
}

export default function Cleanup() {
  const { state } = useLocation()
  const [data, setData] = useState<Status>()
  const [scan, setScan] = useState<Scan>()
  const [busy, setBusy] = useState<Action>()
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<'enable' | FileItem[]>()
  const cancel = useRef<HTMLButtonElement>(null)

  function load() {
    setError('')
    request<Status>(endpoint).then(setData).catch(e => setError(e.message))
  }
  useEffect(load, [])

  if (!data) return <div className="notice" role="status">
    {error || '正在加载清理设置…'} {error && <button className="btn" onClick={load}>重试</button>}
  </div>
  const { configured, settings, nextRun, lastRun } = data
  const blocked = !configured || !!busy

  async function submit(action: Action) {
    setBusy(action)
    setError('')
    try {
      if (action === 'scan') {
        setScan(undefined)
        const result = await request<Scan>(endpoint + '/scan', 'POST')
        if (result.bucket !== settings.bucket) throw new Error('存储空间已更换，请重新加载后扫描。')
        result.candidates.sort((a, b) => b.size - a.size)
        result.usage.sort((a, b) => a.userId - b.userId)
        setScan(result)
      } else if (action === 'enable' || action === 'disable') {
        const status = await request<Status>(endpoint, 'PUT', { enabled: action === 'enable', bucket: settings.bucket })
        if (scan && scan.bucket !== status.settings.bucket) setScan(undefined)
        setData(status)
      } else if (scan && Array.isArray(confirm)) {
        // 请求中断时，部分对象可能已经删除。下一批始终从新的扫描结果选择。
        setScan(undefined)
        setData(await request<Status>(endpoint + '/run', 'POST', {
          names: confirm.map(file => file.name), bucket: scan.bucket,
        }))
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setConfirm(undefined)
      setBusy(undefined)
    }
  }

  return <main className="wrap cleanup">
    <Link className="back-link" to={state?.from ?? '/recent'} state={state?.returnState}><LuArrowLeft />返回知识库</Link>
    <h1>资源清理</h1>
    <p>按用户核对文档、封面和站点图片。成员文件名已隐藏，上传未满 24 小时的文件会保留。请确保多吉云的 <code>wiki/assets/</code> 和 <code>wiki/users/</code> 目录仅供本站使用。</p>
    {error && <p role="alert">{error} <button className="btn" onClick={() => location.reload()}>重新加载</button></p>}
    <div className="cleanup-layout">
      <section className="cleanup-storage">
        <header>
          <h2><LuDatabase />存储空间</h2>
          <button className="btn primary" disabled={blocked} onClick={() => submit('scan')}>
            <LuScanSearch />{busy === 'scan' ? '正在扫描…' : scan ? '重新扫描' : '开始扫描'}
          </button>
        </header>
        {!configured ? <div className="empty" role="status">
          <LuDatabase /><h2>未配置对象存储</h2><p>请先配置多吉云存储、加速域名和 CDN 鉴权密钥。配置前不会执行定时清理。</p>
        </div> : scan ? <Results scan={scan} blocked={blocked} select={setConfirm} />
          : lastRun && busy !== 'scan' ? <p className="cleanup-tip">扫描可查看最新的文件列表和可释放空间，扫描不会删除文件。</p>
          : <div className="empty" role="status">
            <LuScanSearch /><h2>{busy === 'scan' ? '正在核对文件引用…' : '扫描未使用的资源'}</h2>
            <p>扫描后可以查看可释放的空间，选择要删除的文件。扫描不会删除文件。</p>
          </div>}
        {lastRun && <LastRun run={lastRun} />}
      </section>
      <section className="cleanup-settings">
        <header className="cleanup-toggle">
          <h2><LuClock3 /><label htmlFor="cleanup-enabled">定时清理</label></h2>
          <input id="cleanup-enabled" type="checkbox" role="switch" checked={settings.enabled}
            disabled={!!busy || (!configured && !settings.enabled)}
            onChange={e => e.target.checked ? setConfirm('enable') : void submit('disable')} />
        </header>
        <p className="cleanup-time">每天北京时间 <strong>{settings.time}</strong></p>
        <p>默认开启，切换后立即保存。清理时会删除未引用的文件，请避开编辑和导入时段。</p>
        {configured && settings.enabled && nextRun && <p className="cleanup-next" role="status">下次执行 {date(nextRun)}</p>}
        <p>服务重启后会清空最近一次清理记录。</p>
      </section>
    </div>
    {confirm && <Dialog title={confirm === 'enable' ? '确认定时清理' : '删除选中的资源？'} form={false}
      className="modal deleting cleanup-confirm" busy={!!busy} busyLabel={confirm === 'enable' ? '保存中…' : '清理中…'}
      cancelRef={cancel} initialFocusRef={cancel} onDismiss={() => setConfirm(undefined)}
      confirmLabel={confirm === 'enable' ? '确认开启' : '永久删除'} onConfirm={() => submit(confirm === 'enable' ? 'enable' : 'run')}>
      <p>{confirm === 'enable'
        ? `每天北京时间 ${settings.time} 自动删除上传已满 24 小时且未被引用的文件。请先完成编辑和导入。`
        : `已选 ${confirm.length} 个文件，共 ${space(confirm)}。删除前会重新核对已保存的引用，请先完成编辑和导入。`}</p>
      {Array.isArray(confirm) && <ul>{confirm.map(file =>
        <li key={file.name} title={filename(file)}><bdi>{filename(file)}</bdi> · {bytes(file.size)}</li>)}</ul>}
      <p className="danger">请确认 {settings.bucket} 下的 wiki/assets/ 和 wiki/users/ 仅供本站使用。删除后无法恢复。</p>
    </Dialog>}
  </main>
}

function LastRun({ run }: { run: Run }) {
  return <section className="cleanup-history" role="status">
    <h2><LuHistory />最近一次清理</h2>
    <p>{date(run.at)}（北京时间） · {run.scheduled ? '定时' : '手动'}</p>
    <p>删除 {run.deleted} 个，释放 {bytes(run.freedBytes)}，跳过 {run.skipped} 个，失败或待核对 {run.failed} 个。</p>
    {run.error && <p role="alert">{run.error}</p>}
  </section>
}

function Results({ scan, blocked, select }: { scan: Scan; blocked: boolean; select: (items: FileItem[]) => void }) {
  const { candidates, used, total, totalBytes } = scan
  const [start, setStart] = useState(0)
  const [checked, setChecked] = useState(new Set<string>())
  const page = candidates.slice(start, start + batchSize)
  const selected = page.filter(file => checked.has(file.name))
  const all = selected.length === page.length

  function turn(offset: number) {
    setStart(start + offset)
    setChecked(new Set())
  }

  return <>
    <div className="cleanup-summary" role="status">
      <p>共 {total} 个文件，占用 {bytes(totalBytes)}</p>
      <div className="cleanup-bar" aria-hidden>
        <span style={{ flex: used }} /><span style={{ flex: candidates.length }} />
      </div>
      <div className="cleanup-legend">
        <span>引用或保护中 {used}</span><span>可清理 {candidates.length}</span>
      </div>
      <details className="cleanup-usage">
        <summary>按用户查看存储占用</summary>
        <ul>{scan.usage.map(user => <li key={user.userId}>
          <span>用户 #{user.userId}{user.userId === 1 && '（站长，含站点图片）'}</span>
          <span>{user.count} 个文件</span><strong>{bytes(user.bytes)}</strong>
        </li>)}</ul>
      </details>
    </div>
    {!candidates.length ? <div className="empty"><LuCircleCheck /><h2>没有可清理的文件</h2></div>
      : <>
        <header>
          <h2>可释放 {space(candidates)}</h2>
          <button className="btn cleanup-delete" disabled={blocked || !selected.length} onClick={() => select(selected)}>
            <LuTrash2 />清理选中{selected.length ? `（${selected.length}）` : ''}
          </button>
        </header>
        <div className="cleanup-select">
          <label><input type="checkbox" checked={all} disabled={blocked}
            ref={el => { if (el) el.indeterminate = !all && !!selected.length }}
            onChange={() => setChecked(new Set(all ? [] : page.map(file => file.name)))} />
            {candidates.length > batchSize ? '全选本批' : '全选'}</label>
          <span>{selected.length ? '已选 ' + space(selected) : '按文件大小降序'}</span>
          {candidates.length > batchSize && <div>
            <button className="icon-btn" aria-label="上一批" disabled={blocked || !start} onClick={() => turn(-batchSize)}><LuChevronLeft /></button>
            {start + 1}–{start + page.length} / {candidates.length}
            <button className="icon-btn" aria-label="下一批" disabled={blocked || start + batchSize >= candidates.length} onClick={() => turn(batchSize)}><LuChevronRight /></button>
          </div>}
        </div>
        <ul key={start} className="cleanup-files" aria-label="可清理的文件">
          {page.map(file => <li key={file.name}>
            <label title={filename(file)}>
              <input type="checkbox" checked={checked.has(file.name)} disabled={blocked} onChange={e => {
                const next = new Set(checked)
                if (e.target.checked) next.add(file.name)
                else next.delete(file.name)
                setChecked(next)
              }} />
              <bdi>{filename(file)}</bdi>
              <time dateTime={file.uploadedAt}>{date(file.uploadedAt)} 上传</time>
              <span>{bytes(file.size)}</span>
            </label>
          </li>)}
        </ul>
      </>}
  </>
}
