import { useEffect, useLayoutEffect, useRef } from 'react'
import { LuCheck, LuMoon, LuPalette, LuSun } from 'react-icons/lu'
import type { EditorTheme } from '@dingshaohuax/md-editor'

const colors = [
  { id: 'blue', label: '经典蓝' },
  { id: 'orange', label: '活力橙' },
  { id: 'pink', label: '可爱粉' },
  { id: 'green', label: '微信绿' },
] as const
type Theme = { color: typeof colors[number]['id']; appearance: EditorTheme }
const storageKey = 'wiki:reader-theme'

export function readTheme(): Theme {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null')
    if (colors.some(({ id }) => id === saved?.color) && ['dark', 'light'].includes(saved.appearance)) return saved
  } catch { /* 使用默认主题 */ }
  return { color: 'blue', appearance: 'light' }
}

export default function ReaderTheme({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  const menu = useRef<HTMLDivElement>(null)
  const dark = theme.appearance === 'dark'
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.playgroundTheme = theme.color
    root.dataset.vizelTheme = theme.appearance
    return () => {
      delete root.dataset.playgroundTheme
      delete root.dataset.vizelTheme
    }
  }, [theme])

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey) onChange(readTheme())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [onChange])

  function select(next: Theme) {
    menu.current?.hidePopover()
    onChange(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* 当前页仍能切换 */ }
  }

  return <>
    <button title="主题" aria-label="主题" popoverTarget="reader-theme"><LuPalette /></button>
    <div ref={menu} id="reader-theme" className="reader-menu" role="group" aria-label="主题" popover="auto">
      {colors.map(({ id, label }) => <button key={id} aria-pressed={id === theme.color}
        onClick={() => select({ ...theme, color: id })}>
        <span className="reader-swatch" data-theme={id} />{label}
        {id === theme.color && <LuCheck className="reader-check" />}
      </button>)}
      <hr />
      <button onClick={() => select({ ...theme, appearance: dark ? 'light' : 'dark' })}>
        {dark ? <><LuSun />日间模式</> : <><LuMoon />夜间模式</>}
      </button>
    </div>
  </>
}
