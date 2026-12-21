import { useEffect, useState } from 'react'
import { LuCheck, LuCircleCheck, LuCopy, LuLink2 } from 'react-icons/lu'
import { getDocumentSettings, saveDocumentSettings } from '../api/documentSettings'
import SettingsNav from '../components/SettingsNav'
import '../components/permission.css'
import './settings.css'

const choices = [
  { reference: false, Icon: LuCopy, label: '复制到本文', hint: '资源跟随本文权限。可能扩大可见范围时会提示确认。' },
  { reference: true, Icon: LuLink2, label: '引用原资源', hint: '资源跟随来源权限。读者需有权访问来源文档。' },
]

export default function DocumentSettings() {
  const [saved, setSaved] = useState<boolean>()
  const [draft, setDraft] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const choice = draft ?? saved

  function load() {
    setError('')
    getDocumentSettings().then(settings => setSaved(settings.referenceAssets))
      .catch(() => setError('文档设置加载失败'))
  }
  useEffect(load, [])

  async function submit() {
    if (busy || choice === undefined || choice === saved) return
    setError('')
    setBusy(true)
    try {
      await saveDocumentSettings({ referenceAssets: choice })
      setSaved(choice)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <main className="wrap settings">
    <SettingsNav />
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <header>
        <h1>文档设置</h1>
        {draft !== undefined && draft === saved && <span role="status"><LuCircleCheck />已保存</span>}
        <button className="btn primary" disabled={busy || choice === saved}><LuCheck />{busy ? '保存中…' : '保存设置'}</button>
      </header>
      {saved === undefined
        ? error ? <p role="alert">{error} <button type="button" className="btn" onClick={load}>重试</button></p>
          : <p role="status">正在加载文档设置…</p>
        : <section className="document-options">
          <h2 id="asset-paste-label">跨文档粘贴资源</h2>
          <div className="permission-options" role="radiogroup" aria-labelledby="asset-paste-label">
            {choices.map(({ reference, Icon, label, hint }) =>
              <label key={label}>
                <Icon aria-hidden="true" />
                <span>{label}<small>{hint}</small></span>
                <input type="radio" name="asset-paste" checked={choice === reference} disabled={busy}
                  onChange={() => { setDraft(reference); setError('') }} />
              </label>)}
          </div>
          <small>全站生效，仅影响之后粘贴的站内图片、音频、视频和附件。</small>
          {error && <small role="alert">{error}</small>}
        </section>}
    </form>
  </main>
}
