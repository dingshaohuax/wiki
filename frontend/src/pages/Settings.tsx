import { useEffect, useRef, useState } from 'react'
import SettingsNav from '../components/SettingsNav'
import { LuCheck, LuCircleCheck, LuEye, LuGlobe, LuUpload, LuUserPlus, LuX } from 'react-icons/lu'
import { coverInput, previewCover, uploadFile } from '../api/upload'
import type { SiteSettings } from '../api/wiki'
import { SiteBrand, useSite } from '../components/Site'
import { LandingHero } from './Landing'
import './settings.css'

export type Picture = string | { file: File; src: string }
type Draft = Omit<SiteSettings, 'icon'> & { icon: Picture }

export function preview(value: Picture) {
  if (typeof value !== 'string') return value.src
  const url = value.trim()
  return /^(https?:\/\/|\/api\/assets\/(site|profile)-)/i.test(url) ? url : ''
}

export function ImageField({ label, value, change, onError }: {
  label: string; value: Picture; change: (value: Picture) => void; onError: (message: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const uploaded = typeof value !== 'string' || value.startsWith('/api/assets/')
  useEffect(() => {
    if (typeof value !== 'string') return () => URL.revokeObjectURL(value.src)
  }, [value])

  function select(file: File) {
    const picture = previewCover(file)
    if (!picture) return onError(coverInput.error)
    change(picture)
  }

  return <div className="settings-field">
    <label htmlFor={label}>{label}</label>
    <div className="settings-image">
      <div>
        <input id={label} type={uploaded ? 'text' : 'url'} maxLength={2048} readOnly={uploaded}
          placeholder="图片网址，留空使用默认图片" value={typeof value !== 'string' ? value.file.name : uploaded ? '已上传' + label : value}
          onChange={e => change(e.target.value)} />
        {value && <button type="button" className="icon-btn" title="恢复默认图片" aria-label={'移除' + label} onClick={() => change('')}><LuX /></button>}
      </div>
      <input type="file" hidden ref={input} accept={coverInput.accept} onChange={e => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) select(file)
      }} />
      <button className="btn" type="button" aria-label={'上传' + label} onClick={() => input.current?.click()}>
        <LuUpload />{value ? '更换' : '上传'}
      </button>
    </div>
  </div>
}

export default function Settings() {
  const { settings: site, error: loadError, save } = useSite()
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const upload = useRef<AbortController | null>(null)
  useEffect(() => () => upload.current?.abort(), [])

  if (!site) return <main className="wrap settings">
    <SettingsNav />
    <div className="notice" role="status">
      {loadError ? <>站点设置加载失败 <button className="btn" onClick={() => location.reload()}>重新加载</button></> : '正在加载站点设置…'}
    </div>
  </main>

  const form = draft ?? site
  const dirty = (Object.keys(site) as (keyof SiteSettings)[]).some(key => form[key] !== site[key])
  const icon = preview(form.icon)

  function change(values?: Partial<Draft>) {
    setSaved(false)
    setError('')
    setDraft(values && { ...form, ...values })
  }

  async function submit() {
    if (busy || !dirty) return
    const { name, brand, icon, allowRegistration, requireApproval } = form
    if (!name.trim() || !brand.trim()) return setError('请填写站点名称和顶栏名称。')
    const controller = new AbortController()
    upload.current = controller
    setBusy(true)
    setError('')
    try {
      await save({
        name, brand, allowRegistration, requireApproval,
        icon: typeof icon === 'string' ? icon.trim() : (await uploadFile('site-icon', icon.file, controller.signal)).url,
      }, controller.signal)
      setDraft(undefined)
      setSaved(true)
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally {
      upload.current = null
      setBusy(false)
    }
  }

  return <main className="wrap settings">
    <SettingsNav />
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <header>
        <h1>站点设置</h1>
        {saved && <span role="status"><LuCircleCheck />已保存</span>}
        {dirty && <button type="button" className="btn" disabled={busy} onClick={() => change()}>撤销更改</button>}
        <button className="btn primary" disabled={busy || !dirty}><LuCheck />{busy ? '保存中…' : '保存设置'}</button>
        {error && <p role="alert">{error}</p>}
      </header>
      <div className="settings-layout">
        <fieldset disabled={busy}>
          <section>
            <h2><LuGlobe />站点标识</h2>
            <div className="settings-pair">
              <div className="settings-field">
                <label htmlFor="site-name">站点名称</label>
                <input id="site-name" required maxLength={80} value={form.name} onChange={e => change({ name: e.target.value })} />
                <small>显示在浏览器标签页标题末尾</small>
              </div>
              <div className="settings-field">
                <label htmlFor="site-brand">顶栏名称</label>
                <input id="site-brand" required maxLength={24} value={form.brand} onChange={e => change({ brand: e.target.value })} />
                <small>显示在左上角图标旁</small>
              </div>
            </div>
            <ImageField label="站点图标" value={form.icon} change={icon => change({ icon })} onError={setError} />
            <small>顶栏和浏览器标签页共用，建议使用正方形图片。</small>
            <small>{coverInput.hint}</small>
          </section>
          <section>
            <h2><LuUserPlus />用户注册</h2>
            <label className="settings-toggle">允许注册
              <input type="checkbox" role="switch" name="allowRegistration" checked={form.allowRegistration}
                onChange={e => change({ allowRegistration: e.target.checked })} />
            </label>
            <small>关闭后已有账号仍能登录。</small>
            <label className="settings-toggle">注册需要管理员审核
              <input type="checkbox" role="switch" name="requireApproval" checked={form.requireApproval}
                disabled={!form.allowRegistration} onChange={e => change({ requireApproval: e.target.checked })} />
            </label>
            <small>开启审核需配置 <code>WIKI_PUBLIC_URL</code>，管理员通过邮件审批。免审核注册仍需验证邮箱。</small>
          </section>
        </fieldset>
        <aside>
          <h2><LuEye />实时预览</h2>
          {/* 预览中的链接只展示样式，避免跳转丢失未保存的设置。 */}
          <div className="settings-preview" inert>
            <div className="preview-tabs"><i /><div><SiteBrand icon={icon} name={'首页 · ' + form.name} /></div></div>
            <div className="preview-header"><div className="brand"><SiteBrand icon={icon} name={form.brand} /></div></div>
            <LandingHero preview />
          </div>
        </aside>
      </div>
    </form>
  </main>
}
