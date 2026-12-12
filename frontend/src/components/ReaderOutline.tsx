import { useEffect, useRef, useState } from 'react'
import type { EditorOutlineItem } from '@dingshaohuax/md-editor'
import { LuCircleChevronUp } from 'react-icons/lu'

export function OutlineProgress() {
  const [progress, setProgress] = useState(0)
  useEffect(() => {
    const root = document.documentElement
    function update() {
      const range = root.scrollHeight - root.clientHeight
      const percent = range > 0 ? Math.round(root.scrollTop / range * 100) : 0
      setProgress(Math.max(0, Math.min(100, percent)))
    }
    const observer = new ResizeObserver(update)
    observer.observe(document.body)
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])

  return <svg className="reader-outline-progress" viewBox="0 0 14 14" fill="none" strokeWidth="2" aria-hidden="true">
    {progress < 100 && <circle cx="7" cy="7" r="6" stroke="var(--playground-divider)" />}
    {progress > 0 && <circle cx="7" cy="7" r="6" stroke="var(--playground-progress)" strokeLinecap="round"
      pathLength="100" strokeDasharray={progress < 100 ? `${progress} 100` : undefined} transform="rotate(-90 7 7)" />}
  </svg>
}

export default function ReaderOutline({ items, activeId, mobileOpen, jump }: {
  items?: EditorOutlineItem[]; activeId?: string | null; mobileOpen?: boolean; jump?: (id: string | null) => void
}) {
  const listRef = useRef<HTMLUListElement>(null)
  const firstLevel = items?.reduce((level, item) => Math.min(level, item.level), 6) ?? 6
  useEffect(() => {
    const list = listRef.current
    const current = list?.querySelector('[aria-current="location"]')
    if (!list || !current) return
    // 仅滚动目录，避免带动正文。
    const bounds = list.getBoundingClientRect()
    const item = current.getBoundingClientRect()
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom
  }, [activeId, items, mobileOpen])

  return <nav id="reader-outline" className="reader-outline" aria-label="本文目录" aria-busy={!jump}>
    <h2 className="reader-outline-title">目录<OutlineProgress /></h2>
    {!items ? <div className="reader-navigation-skeleton" aria-hidden="true">
      <span style={{ width: '72%' }} />
      <span style={{ width: '56%' }} />
      <span style={{ width: '64%' }} />
    </div> : items.length ? <ul className="reader-outline-list" ref={listRef}>
      {items.map(({ id, title, level }) => <li key={id}>
        <button className="reader-outline-item" aria-current={id === activeId ? 'location' : undefined}
          style={{ paddingInlineStart: (level - firstLevel) * 12 }} disabled={!jump} onClick={() => jump?.(id)}>{title}</button>
      </li>)}
    </ul> : <p className="reader-outline-empty">添加标题后，目录会显示在这里。</p>}
    <hr className="reader-outline-divider" />
    <button className="reader-outline-top" disabled={!jump} onClick={() => jump?.(null)}><LuCircleChevronUp size={16} />回到顶部</button>
  </nav>
}
