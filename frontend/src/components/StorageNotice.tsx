import { LuArrowUpRight, LuTriangleAlert, LuX } from 'react-icons/lu'
import { bytes } from '../api/storage'
import { StorageQuotaError } from '../api/upload'
import './storage-notice.css'

export function renderUploadError(error: Error, dismiss: () => void) {
  if (!(error instanceof StorageQuotaError)) return null
  const { remainingBytes, requiredBytes } = error
  // 两个数四舍五入后可能相同，此时显示精确字节数。
  const format = bytes(remainingBytes) === bytes(requiredBytes) ? (n: number) => n.toLocaleString('zh-CN') + ' 字节' : bytes
  return <div className="storage-notice">
    <span className="storage-warning-icon" aria-hidden="true"><LuTriangleAlert /></span>
    <div role="alert">
      <strong>存储空间不足</strong>
      <p>剩余 <b>{format(remainingBytes)}</b>，本次上传需要 <b>{format(requiredBytes)}</b>。</p>
      <p>请清理未使用的文件后重试。</p>
    </div>
    <button className="icon-btn" type="button" aria-label="关闭提示" onClick={dismiss}><LuX /></button>
    <a className="btn primary" href="/account/storage" target="_blank" rel="noopener noreferrer"
      title="在新标签页打开存储空间">前往清理<LuArrowUpRight aria-hidden="true" /></a>
  </div>
}
