import { useState } from 'react'
import { LuChevronLeft, LuChevronRight, LuCircleCheck, LuTrash2 } from 'react-icons/lu'
import { bytes, date, filename, space, type FileItem } from '../api/storage'

const batchSize = 100

export default function CleanupFiles({ candidates, blocked, select }: {
  candidates: FileItem[]; blocked: boolean; select: (items: FileItem[]) => void
}) {
  const [start, setStart] = useState(0)
  const [checked, setChecked] = useState(new Set<string>())
  const page = candidates.slice(start, start + batchSize)
  const selected = page.filter(file => checked.has(file.name))
  const all = selected.length === page.length

  function turn(offset: number) {
    setStart(start + offset)
    setChecked(new Set())
  }

  if (!candidates.length) return <div className="empty"><LuCircleCheck /><h2>没有可清理的文件</h2></div>
  return <>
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
  </>
}
