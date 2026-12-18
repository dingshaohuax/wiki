import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { LuArrowLeft, LuCheck, LuCircleCheck, LuEye, LuGlobe, LuImage, LuUpload, LuUserPlus, LuX } from 'react-icons/lu'
import { coverInput, previewCover, uploadFile } from '../api/upload'
import type { SiteSettings } from '../api/wiki'
import { SiteBrand, useSite } from '../components/Site'
import SiteBanner from '../components/SiteBanner'
import './settings.css'

export type Picture = string | { file: File; src: string }
type Draft = Omit<SiteSettings, 'icon' | 'banner'> & { icon: Picture; banner: Picture }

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
  const { state } = useLocation()
  const { site, error: loadError, save } = useSite()
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const upload = useRef<AbortController | null>(null)
  useEffect(() => () => upload.current?.abort(), [])

  if (!site) return <div className="notice" role="status">
    {loadError ? <>站点设置加载失败 <button className="btn" onClick={() => location.reload()}>重新加载</button></> : '正在加载站点设置…'}
  </div>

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
    const { name, brand, title, subtitle, icon, banner, allowRegistration, requireApproval } = form
    if (!name.trim() || !brand.trim() || !title.trim()) return setError('请填写站点名称、顶栏名称和首页标题。')
    const controller = new AbortController()
    upload.current = controller
    setBusy(true)
    setError('')
    try {
      const picture = async (value: Picture, target: 'site-icon' | 'site-banner') => typeof value === 'string'
        ? value.trim() : (await uploadFile(target, value.file, controller.signal)).url
      await save({
        name, brand, title, subtitle, allowRegistration, requireApproval,
        icon: await picture(icon, 'site-icon'),
        banner: await picture(banner, 'site-banner'),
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
    <Link className="back-link" to={state?.from ?? '/recent'} state={state?.returnState}><LuArrowLeft />返回知识库</Link>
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
          <section>
            <h2><LuImage />首页横幅</h2>
            <ImageField label="横幅图片" value={form.banner} change={banner => change({ banner })} onError={setError} />
            <small>建议使用宽幅图片，主体靠右，左侧留给文字。</small>
            <label className="settings-field">首页标题
              <input required maxLength={80} value={form.title} onChange={e => change({ title: e.target.value })} />
            </label>
            <label className="settings-field">副标题
              <textarea maxLength={200} rows={3} value={form.subtitle} placeholder="选填" aria-describedby="subtitle-hint"
                onChange={e => change({ subtitle: e.target.value })} />
            </label>
            <small id="subtitle-hint">支持基础 Markdown 语法</small>
          </section>
          <small>{coverInput.hint}</small>
        </fieldset>
        <aside>
          <h2><LuEye />实时预览</h2>
          {/* 预览中的链接只展示样式，避免跳转丢失未保存的设置。 */}
          <div className="settings-preview" inert>
            <div className="preview-tabs"><i /><div><SiteBrand icon={icon} name={'最近发布 · ' + form.name} /></div></div>
            <div className="preview-header"><div className="brand"><SiteBrand icon={icon} name={form.brand} /></div></div>
            <SiteBanner title={form.title} subtitle={form.subtitle} image={preview(form.banner)} />
          </div>
        </aside>
      </div>
    </form>
  </main>
}
