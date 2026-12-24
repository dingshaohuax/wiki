import { createContext, use, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { request, type SiteSettings } from '../api/wiki.ts'

const endpoint = '/api/site-settings'
const defaultIcon = '/logo.svg'
type SiteIdentity = Pick<SiteSettings, 'name' | 'brand' | 'icon'>

declare global {
  interface Window { wikiSiteBrand?: SiteIdentity }
}

// 生产页面和文档直达页已内嵌公开配置。Vite 普通页面通过接口读取。
function initialSettings(): SiteSettings | undefined {
  const data = document.getElementById('site-settings')?.textContent
  if (data) {
    try { return JSON.parse(data) } catch { /* 回退到接口 */ }
  }
}

type SiteState = {
  site?: SiteIdentity
  settings?: SiteSettings
  titleSuffix: string
  error: string
  save: (settings: SiteSettings, signal: AbortSignal) => Promise<void>
}
const SiteContext = createContext<SiteState | null>(null)
export function useSite() { return use(SiteContext)! }

export function SiteProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState(initialSettings)
  const [error, setError] = useState('')
  // 本地缓存仅用于展示，不能代替最新的站点设置或阻止请求。
  const site = settings ?? (typeof window !== 'undefined' ? window.wikiSiteBrand : undefined)

  useEffect(() => {
    if (!settings) {
      request<SiteSettings>(endpoint).then(setSettings).catch(e => setError(e.message))
      return
    }
    const { name, brand, icon } = settings
    try {
      const value = JSON.stringify({ name, brand, icon })
      if (localStorage.getItem('wiki:site-brand') !== value) localStorage.setItem('wiki:site-brand', value)
    } catch { /* 禁用本地存储时仍使用当前配置 */ }
  }, [settings])

  useLayoutEffect(() => {
    if (!site) return
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    const href = site.icon || defaultIcon
    if (icon && icon.getAttribute('href') !== href) icon.href = href
  }, [site?.icon])

  async function save(settings: SiteSettings, signal: AbortSignal) {
    setSettings(await request<SiteSettings>(endpoint, 'PUT', settings, signal))
  }

  const titleSuffix = site ? ' · ' + site.name : ''
  return <SiteContext value={{ site, settings, titleSuffix, error, save }}>{children}</SiteContext>
}

export function SiteBrand({ name, icon }: { name: string; icon?: string }) {
  return <>
    <img alt="" src={icon || defaultIcon} onError={e => {
      if (e.currentTarget.getAttribute('src') !== defaultIcon) e.currentTarget.src = defaultIcon
    }} />
    <span title={name}>{name}</span>
  </>
}
