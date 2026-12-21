import { createContext, use, useEffect, useLayoutEffect, useState } from 'react'
import { LuMoon, LuSun } from 'react-icons/lu'
import type { Profile } from '../api/wiki'

export const colors = [
  { id: 'blue', label: '经典蓝' },
  { id: 'orange', label: '活力橙' },
  { id: 'pink', label: '可爱粉' },
  { id: 'green', label: '微信绿' },
] as const

export type Mode = 'system' | 'light' | 'dark'
const storageKey = 'wiki:reader-theme'

function readMode(): Mode {
  try {
    const mode = JSON.parse(localStorage.getItem(storageKey) || 'null')?.appearance
    if (mode === 'light' || mode === 'dark') return mode
  } catch { /* 跟随系统 */ }
  return 'system'
}

export function useTheme() {
  const [mode, setMode] = useState(readMode)
  const [media] = useState(() => matchMedia('(prefers-color-scheme: dark)'))
  const [systemDark, setSystemDark] = useState(media.matches)
  const appearance = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode

  useLayoutEffect(() => {
    document.documentElement.dataset.vizelTheme = appearance
  }, [appearance])

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setMode(readMode())
    }
    function update() { setSystemDark(media.matches) }
    update()
    media.addEventListener('change', update)
    window.addEventListener('storage', sync)
    return () => {
      media.removeEventListener('change', update)
      window.removeEventListener('storage', sync)
    }
  }, [media])

  function select(next: Mode) {
    setMode(next)
    try { localStorage.setItem(storageKey, JSON.stringify({ appearance: next })) } catch { /* 当前页仍能切换 */ }
  }
  return { mode, appearance, select } as const
}

export function useProfileColor(color: Profile['themeColor'] = 'blue') {
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.playgroundTheme = color
    return () => { root.dataset.playgroundTheme = 'blue' }
  }, [color])
}

export const ThemeContext = createContext<ReturnType<typeof useTheme> | null>(null)

export default function ReaderTheme({ collapsed }: { collapsed?: boolean }) {
  const theme = use(ThemeContext)!
  const dark = theme.appearance === 'dark'
  const target = dark ? '日间' : '夜间'
  const label = collapsed ? target : '切换到' + target + '模式'
  return <button className="reader-theme" title={label} aria-label={label} onClick={() => theme.select(dark ? 'light' : 'dark')}>
    {dark ? <LuSun /> : <LuMoon />}
    {collapsed && target}
  </button>
}
