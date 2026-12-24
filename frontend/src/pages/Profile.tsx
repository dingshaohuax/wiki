import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { LuCheck, LuEye, LuImage, LuLink2, LuPalette, LuUserRound } from 'react-icons/lu'
import { uploadFile } from '../api/upload'
import { request, type Profile } from '../api/wiki'
import { colors, useProfileColor, type Mode } from '../components/ReaderTheme'
import SettingsNav from '../components/SettingsNav'
import SiteBanner from '../components/SiteBanner'
import MarkdownDescription from '../components/MarkdownDescription'
import { syncProfilePreview } from './profilePreview'
import { ImageField, preview, type Picture } from './Settings'

type Draft = Pick<Profile, 'username' | 'nickname' | 'bio' | 'themeColor'> & { avatar: Picture; banner: Picture }

export default function ProfileSettings({ mode, onModeChange, onSaved }: {
  mode: Mode; onModeChange: (mode: Mode) => void; onSaved: (profile: Profile) => void
}) {
  const { state } = useLocation()
  const navigate = useNavigate()
  const [profile, setProfile] = useState<Profile>()
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const upload = useRef<AbortController | null>(null)

  const [availability, setAvailability] = useState<{ available: boolean; message: string }>()
  const candidate = draft && draft.username !== profile?.username ? draft.username : undefined
  const invalid = candidate !== undefined && !/^[a-z][a-z0-9]{1,31}$/.test(candidate)
  const blocked = candidate !== undefined && (invalid || !availability?.available)

  useEffect(() => {
    if (candidate === undefined || invalid) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        await request('/api/profile/username?username=' + encodeURIComponent(candidate), 'GET', undefined, controller.signal)
        if (!controller.signal.aborted) setAvailability({ available: true, message: '用户名可用' })
      } catch (e) {
        if (!controller.signal.aborted) setAvailability({ available: false, message: (e as Error).message })
      }
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [candidate, invalid])

  function load() {
    setError('')
    request<Profile>('/api/profile').then(setProfile).catch(e => setError(e.message))
  }
  useEffect(() => {
    load()
    return () => upload.current?.abort()
  }, [])

  useProfileColor(draft?.themeColor ?? profile?.themeColor)
  if (!profile) return <main className="wrap settings">
    <SettingsNav />
    {error ? <div className="notice" role="alert">{error} <button className="btn" onClick={load}>重试</button></div>
      : <div className="notice" role="status">正在加载个人资料…</div>}
  </main>

  const form = draft ?? profile
  const dirty = draft && (Object.keys(draft) as (keyof Draft)[]).some(key => draft[key] !== profile[key])
  const url = '/' + form.username

  function change(values?: Partial<Draft>) {
    setError('')
    if (!values || values.username !== undefined) setAvailability(undefined)
    setDraft(values && { ...form, ...values })
  }

  async function submit() {
    if (busy || !dirty || blocked || !profile) return
    const { nickname, bio, avatar, banner } = form
    const controller = new AbortController()
    upload.current = controller
    setBusy(true)
    setError('')
    try {
      const picture = async (value: Picture, target: 'profile-avatar' | 'profile-banner') => typeof value === 'string'
        ? value.trim() : (await uploadFile(target, value.file, controller.signal)).url
      const saved = await request<Profile>('/api/profile', 'PUT', {
        username: candidate, nickname, bio, themeColor: form.themeColor,
        avatar: await picture(avatar, 'profile-avatar'),
        banner: await picture(banner, 'profile-banner'),
      }, controller.signal)
      syncProfilePreview(profile.username, saved)
      if (saved.username !== profile.username && state?.from) {
        const oldPath = new RegExp('^/(guestbook/)?' + profile.username + '(?=[/?#]|$)')
        const from = state.from.replace(oldPath, '/$1' + saved.username)
        if (from !== state.from) navigate('.', { replace: true, state: { ...state, from } })
      }
      setAvailability(undefined)
      setProfile(saved)
      setDraft(undefined)
      onSaved(saved)
    } catch (e) {
      if (!controller.signal.aborted) {
        const err = e as Error & { status?: number }
        if (candidate && err.status === 409) setAvailability({ available: false, message: err.message })
        setError(err.message)
      }
    } finally {
      upload.current = null
      setBusy(false)
    }
  }

  return <main className="wrap settings">
    <SettingsNav />
    <form onSubmit={e => {
      e.preventDefault()
      if (!form.nickname.trim()) return setError('请填写昵称。')
      void submit()
    }}>
      <header>
        <h1>基本资料</h1>
        {dirty && <button type="button" className="btn" disabled={busy} onClick={() => change()}>撤销更改</button>}
        <button className="btn primary" disabled={busy || !dirty || blocked}><LuCheck />{busy ? '保存中…' : '保存资料'}</button>
        {error && <p role="alert">{error}</p>}
      </header>
      <div className="settings-layout">
        <fieldset className="profile-fields" disabled={busy}>
          <section>
            <h2><LuUserRound />公开资料</h2>
            <label className="settings-field">用户名
              <input required maxLength={32} autoCapitalize="none" spellCheck={false} value={form.username}
                aria-describedby="username-hint" aria-invalid={invalid || availability?.available === false}
                onChange={e => change({ username: e.target.value })} />
            </label>
            <small id="username-hint">限字母和数字{' '}
              <span aria-live="polite" className={invalid || availability?.available === false ? 'username-error' : availability?.available ? 'username-ok' : undefined}>
                {candidate === undefined ? null
                  : invalid ? '需 2–32 位，以小写字母开头，仅用小写字母和数字'
                  : availability?.message ?? '检查中…'}
              </span>
            </small>
            <label className="settings-field">昵称
              <input required maxLength={80} value={form.nickname} onChange={e => change({ nickname: e.target.value })} />
            </label>
            <label className="settings-field">简介
              <textarea rows={3} maxLength={500} value={form.bio} placeholder="选填，支持基础 Markdown 语法"
                onChange={e => change({ bio: e.target.value })} />
            </label>
          </section>
          <section>
            <h2><LuPalette />外观设置</h2>
            <div className="settings-field">
              <span id="display-label">显示模式</span>
              <div className="appearance-options" role="group" aria-labelledby="display-label">
                {([['light', '日间'], ['dark', '夜间'], ['system', '跟随系统']] as const).map(([id, label]) =>
                  <button key={id} type="button" className="btn" aria-pressed={mode === id}
                    onClick={() => onModeChange(id)}>{label}</button>)}
              </div>
            </div>
            <small>仅在当前浏览器生效，切换后自动保存。</small>
            <div className="settings-field">
              <span id="color-label">主页主题</span>
              <div className="appearance-options" role="group" aria-labelledby="color-label">
                {colors.map(({ id, label }) =>
                  <button key={id} type="button" className="btn" aria-pressed={form.themeColor === id}
                    onClick={() => change({ themeColor: id })}>
                    <span className="reader-swatch" data-theme={id} />{label}
                  </button>)}
              </div>
            </div>
            <small>保存资料后，所有访客都能看到你的主页配色。</small>
          </section>
          <section>
            <h2><LuImage />主页图片</h2>
            <ImageField label="头像" value={form.avatar} change={avatar => change({ avatar })} onError={setError} />
            <ImageField label="横幅" value={form.banner} change={banner => change({ banner })} onError={setError} />
          </section>
        </fieldset>
        <aside>
          <h2><LuEye />主页预览</h2>
          <div className="settings-preview" inert>
            <SiteBanner title={form.nickname} subtitle={<MarkdownDescription content={form.bio} variant="banner" />} image={preview(form.banner)}
              profile={{ avatar: preview(form.avatar) }} />
          </div>
          {candidate === undefined
            ? <Link className="back-link profile-url" to={url}><LuLink2 />{location.origin + url}</Link>
            : <span className="back-link profile-url"><LuLink2 />{location.origin + url}</span>}
        </aside>
      </div>
    </form>
  </main>
}
