import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { LuArrowLeft, LuCheck, LuEye, LuImage, LuLink2, LuUserRound } from 'react-icons/lu'
import { coverInput, uploadFile } from '../api/upload'
import { request, type Profile } from '../api/wiki'
import SiteBanner from '../components/SiteBanner'
import { ImageField, preview, type Picture } from './Settings'

type Draft = Pick<Profile, 'nickname' | 'bio'> & { avatar: Picture; banner: Picture }

export default function ProfileSettings({ onSaved }: { onSaved: (profile: Profile) => void }) {
  const { state } = useLocation()
  const [profile, setProfile] = useState<Profile>()
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const upload = useRef<AbortController | null>(null)

  function load() {
    setError('')
    request<Profile>('/api/profile').then(setProfile).catch(e => setError(e.message))
  }
  useEffect(() => {
    load()
    return () => upload.current?.abort()
  }, [])

  if (!profile) return error
    ? <div className="notice" role="alert">{error} <button className="btn" onClick={load}>重试</button></div>
    : <div className="notice" role="status">正在加载个人资料…</div>

  const form = draft ?? profile
  const dirty = draft && (Object.keys(draft) as (keyof Draft)[]).some(key => draft[key] !== profile[key])
  const url = '/' + profile.username

  function change(values?: Partial<Draft>) {
    setError('')
    setDraft(values && { ...form, ...values })
  }

  async function submit() {
    if (busy || !dirty) return
    const { nickname, bio, avatar, banner } = form
    const controller = new AbortController()
    upload.current = controller
    setBusy(true)
    setError('')
    try {
      const picture = async (value: Picture, target: 'profile-avatar' | 'profile-banner') => typeof value === 'string'
        ? value.trim() : (await uploadFile(target, value.file, controller.signal)).url
      const saved = await request<Profile>('/api/profile', 'PUT', {
        nickname, bio,
        avatar: await picture(avatar, 'profile-avatar'),
        banner: await picture(banner, 'profile-banner'),
      }, controller.signal)
      setProfile(saved)
      setDraft(undefined)
      onSaved(saved)
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally {
      upload.current = null
      setBusy(false)
    }
  }

  return <main className="wrap settings">
    <Link className="back-link" to={state?.from ?? '/recent'} state={state?.returnState}><LuArrowLeft />返回知识库</Link>
    <form onSubmit={e => {
      e.preventDefault()
      if (!form.nickname.trim()) return setError('请填写昵称。')
      void submit()
    }}>
      <header>
        <h1>个人资料</h1>
        {dirty && <button type="button" className="btn" disabled={busy} onClick={() => change()}>撤销更改</button>}
        <button className="btn primary" disabled={busy || !dirty}><LuCheck />{busy ? '保存中…' : '保存资料'}</button>
        {error && <p role="alert">{error}</p>}
      </header>
      <div className="settings-layout">
        <fieldset disabled={busy}>
          <section>
            <h2><LuUserRound />公开资料</h2>
            <label className="settings-field">用户名
              <input readOnly value={profile.username} />
            </label>
            <small>用户名用于登录和主页地址，无法修改。</small>
            <label className="settings-field">昵称
              <input required maxLength={80} value={form.nickname} onChange={e => change({ nickname: e.target.value })} />
            </label>
            <small>昵称显示在个人主页，可以和其他人相同。</small>
            <label className="settings-field">简介
              <textarea rows={3} maxLength={500} value={form.bio} placeholder="选填，支持基础 Markdown 语法"
                onChange={e => change({ bio: e.target.value })} />
            </label>
          </section>
          <section>
            <h2><LuImage />主页图片</h2>
            <ImageField label="头像" value={form.avatar} change={avatar => change({ avatar })} onError={setError} />
            <ImageField label="横幅图片" value={form.banner} change={banner => change({ banner })} onError={setError} />
            <small>头像建议使用正方形图片，横幅建议使用主体靠右的宽幅图片。</small>
          </section>
          <small>{coverInput.hint}</small>
        </fieldset>
        <aside>
          <h2><LuEye />主页预览</h2>
          <div className="settings-preview" inert>
            <SiteBanner title={form.nickname} subtitle={form.bio} image={preview(form.banner)}
              profile={{ username: profile.username, avatar: preview(form.avatar) }} />
          </div>
          <Link className="back-link profile-url" to={url}><LuLink2 />{location.origin + url}</Link>
        </aside>
      </div>
    </form>
  </main>
}
