import { useEffect, useRef, useState } from 'react'
import { LuClock3, LuDatabase, LuRefreshCw } from 'react-icons/lu'
import { bytes, filename, space, storageEndpoint, type FileItem, type StorageSummary } from '../api/storage'
import { request } from '../api/wiki'
import CleanupFiles from '../components/CleanupFiles'
import Dialog from '../components/Dialog'
import SettingsNav from '../components/SettingsNav'
import StorageMeter from '../components/StorageMeter'
import './cleanup.css'

type Details = StorageSummary & { scope: string; candidates: FileItem[] }
type CleanupResult = { deleted: number; freedBytes: number; skipped: number }

export default function Storage() {
  const [data, setData] = useState<Details>()
  const [error, setError] = useState('')
  const [result, setResult] = useState<CleanupResult>()
  const [selection, setSelection] = useState<FileItem[]>()
  const [busy, setBusy] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)

  function load() {
    setData(undefined)
    setError('')
    request<Details>(storageEndpoint + '?details=true').then(details => {
      details.candidates?.sort((a, b) => b.size - a.size)
      setData(details)
    }).catch(e => setError(e.message))
  }
  useEffect(load, [])

  async function clean() {
    if (!selection || !data || busy) return
    setBusy(true)
    setResult(undefined)
    try {
      const done = await request<CleanupResult>(storageEndpoint + '/cleanup', 'POST', {
        scope: data.scope, names: selection.map(file => file.name),
      })
      setResult(done)
      load()
    } catch (e) {
      // 删除结果可能不完整，重新扫描后才能再次选择。
      setData(undefined)
      setError((e as Error).message)
    } finally {
      setSelection(undefined)
      setBusy(false)
    }
  }

  return <main className="wrap cleanup">
    <SettingsNav />
    <h1>存储空间</h1>
    <p>图片、音视频和附件按实际文件大小计入用量。同一文件多次引用只算一次，文档文字和站外链接不占用空间。</p>
    {result && <p className="cleanup-tip" role="status">
      已清理 {result.deleted} 个文件，释放 {bytes(result.freedBytes)}。{result.skipped > 0 && `已跳过 ${result.skipped} 个文件。`}
    </p>}
    {!data ? error
      ? <p role="alert">{error} <button className="btn" onClick={load}>重新读取</button></p>
      : <p className="notice" role="status">正在核对用量和文件引用…</p>
      : !data.configured ? <p className="notice" role="status">本站未配置文件存储。</p>
      : <div className="cleanup-layout">
        <section className="cleanup-storage">
          <header>
            <h2><LuDatabase />空间用量</h2>
            <button className="btn" disabled={busy} onClick={() => { setResult(undefined); load() }}><LuRefreshCw />刷新</button>
          </header>
          <Summary data={data} />
          <CleanupFiles candidates={data.candidates} blocked={busy} select={setSelection} />
        </section>
        <aside className="cleanup-settings">
          <h2><LuClock3 />清理规则</h2>
          <p className="cleanup-time">{data.cleanupEnabled
            ? `全站每天北京时间 ${data.cleanupTime} 自动清理。`
            : '全站自动清理已关闭，你仍可手动清理。'}</p>
          <p>手动和自动清理都只删除上传满 24 小时且未被引用的文件。</p>
          <p>移除文档中的引用后，文件仍占用空间，清理成功后才会释放。</p>
        </aside>
      </div>}
    {selection && <Dialog title="清理选中的文件？" form={false} className="modal deleting cleanup-confirm"
      busy={busy} busyLabel="清理中…" cancelRef={cancel} initialFocusRef={cancel}
      onDismiss={() => setSelection(undefined)} confirmLabel="永久删除" onConfirm={clean}>
      <p>已选 {selection.length} 个文件，共 {space(selection)}。删除前会重新核对已保存的引用。</p>
      <ul>{selection.map(file => <li key={file.name}><bdi>{filename(file)}</bdi> · {bytes(file.size)}</li>)}</ul>
      <p className="danger">请先完成编辑和导入。删除后无法恢复。</p>
    </Dialog>}
  </main>
}

function Summary({ data }: { data: Details }) {
  const { usedBytes, limitBytes, candidates } = data
  const pending = candidates.reduce((sum, file) => sum + file.size, 0)
  return <div className="cleanup-summary" role="status">
    <StorageMeter data={data} />
    <div className="storage-breakdown">
      <span>引用或保护中 {bytes(usedBytes - pending)}</span>
      <span>待清理 {bytes(pending)}</span>
      {limitBytes > 0 && <span>剩余 {bytes(Math.max(0, limitBytes - usedBytes))}</span>}
    </div>
    {limitBytes > 0 && usedBytes >= limitBytes && <p role="alert">存储空间已满，新增上传前请先清理文件。仍可编辑文字和复用已有文件。</p>}
  </div>
}
