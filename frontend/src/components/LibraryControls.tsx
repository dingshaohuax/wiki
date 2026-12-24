import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { LuChevronDown, LuFilePenLine } from 'react-icons/lu'

const filters = [['', '全部'], ['book', '仅手册'], ['document', '仅独立文档']] as const

export function catalogKind(params: URLSearchParams) {
  return filters.find(([value]) => value === params.get('kind'))?.[0] ?? ''
}

export function FilterButtons({ kind = '', select }: { kind?: string; select?: (value: string) => void }) {
  return <div role="group" aria-label="内容类型" className="library-filters" inert={!select}>
    {filters.map(([value, label]) => <button key={value} value={value} aria-pressed={kind === value}
      onClick={() => select?.(value)}>{label}</button>)}
  </div>
}

export function LibraryFilters() {
  const [params, setParams] = useSearchParams()
  return <FilterButtons kind={catalogKind(params)} select={value => {
    const next = new URLSearchParams(params)
    if (value) next.set('kind', value)
    else next.delete('kind')
    setParams(next, { replace: true, preventScrollReset: true })
  }} />
}

export function LibraryCreate({ busy, write, children }: {
  busy?: boolean; write?: () => void; children?: ReactNode
}) {
  return <div className="library-create" inert={!write}>
    <button className="btn primary" disabled={busy} onClick={write}><LuFilePenLine />写文档</button>
    <button className="btn primary" disabled={busy} popoverTarget="library-new" aria-label="新建" title="新建">
      <LuChevronDown />
    </button>
    {children}
  </div>
}
