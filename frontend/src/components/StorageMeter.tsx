import { bytes, type StorageSummary } from '../api/storage'
import './storage-meter.css'

export default function StorageMeter({ data }: { data: StorageSummary }) {
  const { usedBytes, limitBytes } = data
  const percent = limitBytes ? usedBytes * 100 / limitBytes : 0
  const fill = Math.min(100, percent)
  const usage = `已用 ${bytes(usedBytes)} / ${limitBytes ? bytes(limitBytes) : '不限'}`
  const level = percent >= 95 ? 'danger' : percent >= 80 ? 'warning' : undefined

  return <span className="storage-meter" data-level={level}>
    <span className="storage-caption">{usage}
      {limitBytes > 0 && <b>{percent > 0 && percent < 1 ? '<1' : Math.floor(percent)}%</b>}
    </span>
    {limitBytes > 0 && <span className="storage-track" role="meter" aria-label="存储用量"
      aria-valuenow={fill} aria-valuemin={0} aria-valuemax={100} aria-valuetext={usage}>
      <span style={{ width: fill + '%' }} />
    </span>}
  </span>
}
