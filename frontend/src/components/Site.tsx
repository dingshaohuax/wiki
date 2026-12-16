import { createContext, use, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { request, type SiteSettings } from '../api/wiki'

const endpoint = '/api/site-settings'
const defaultIcon = '/logo.svg'

// 生产页面和文档直达页已内嵌公开配置。Vite 普通页面通过接口读取。
function initialSettings(): SiteSettings | undefined {
  const data = document.getElementById('site-settings')?.textContent
  if (data) {
    try { return JSON.parse(data) } catch { /* 回退到接口 */ }
  }
}

type SiteState = {
  site?: SiteSettings
  titleSuffix: string
  error: string
  save: (settings: SiteSettings, signal: AbortSignal) => Promise<void>
}
const SiteContext = createContext<SiteState | null>(null)
export function useSite() { return use(SiteContext)! }

export function SiteProvider({ children }: { children: ReactNode }) {
  const [site, setSite] = useState(initialSettings)
  const [error, setError] = useState('')

  useEffect(() => {
    if (site) return
    request<SiteSettings>(endpoint).then(setSite).catch(e => setError(e.message))
  }, [site])

  useLayoutEffect(() => {
    if (!site) return
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    const href = site.icon || defaultIcon
    if (icon && icon.getAttribute('href') !== href) icon.href = href
  }, [site?.icon])

  async function save(settings: SiteSettings, signal: AbortSignal) {
    setSite(await request<SiteSettings>(endpoint, 'PUT', settings, signal))
  }

  const titleSuffix = site ? ' · ' + site.name : ''
  return <SiteContext value={{ site, titleSuffix, error, save }}>{children}</SiteContext>
}

export function SiteBrand({ name, icon }: { name: string; icon?: string }) {
  return <>
    <img key={icon} alt="" src={icon || defaultIcon} onError={e => {
      if (e.currentTarget.getAttribute('src') !== defaultIcon) e.currentTarget.src = defaultIcon
    }} />
    <span title={name}>{name}</span>
  </>
}
