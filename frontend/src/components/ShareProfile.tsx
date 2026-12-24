import { useEffect, useState } from 'react'
import { LuCheck, LuShare2 } from 'react-icons/lu'

// 静态模板先显示图标，React 挂载后直接使用路由里的用户名。
export default function ShareProfile({ username }: { username?: string }) {
  const [copied, setCopied] = useState<boolean>()
  const url = () => location.origin + '/' + username
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(undefined), 2400)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(url())
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  const label = copied ? '主页链接已复制' : '分享主页'
  return copied === false
    ? <input className="share-profile" aria-label="请手动复制主页链接" readOnly value={url()} autoFocus
      onFocus={e => e.currentTarget.select()} onBlur={() => setCopied(undefined)} />
    : <button type="button" className="share-profile" inert={!username} onClick={copy} aria-live="polite" aria-label={label} title={label}>
      {copied ? <LuCheck aria-hidden /> : <LuShare2 aria-hidden />}
    </button>
}
