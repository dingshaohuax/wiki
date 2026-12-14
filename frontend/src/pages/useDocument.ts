import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { request, type Article } from '../api/wiki'

export const untitled = '未命名文档'
type Changes = Partial<Pick<Article, 'title' | 'content'>>
export type SaveState =
  | { state: 'pending' }
  | { state: 'saving'; mode: 'auto' | 'manual' }
  | { state: 'saved'; savedAt: number }
  | { state: 'error'; message: string; needsRefresh: boolean }

function changed(draft?: Article, saved?: Article) {
  return !!draft && !!saved && ((draft.title.trim() || untitled) !== saved.title || draft.content !== saved.content)
}

export default function useDocument(onSaved: (article: Article) => void) {
  const [article, setArticle] = useState<Article>()
  const [status, setStatus] = useState<SaveState>()
  const failure = status?.state === 'error' ? status : undefined
  const saving = status?.state === 'saving'
  const [composing, setComposing] = useState(false)
  const draft = useRef<Article>(undefined)
  const confirmed = useRef<Article>(undefined)
  const pending = useRef<Promise<boolean>>(null)
  const dirty = changed(article, confirmed.current)

  function open(next?: Article) {
    confirmed.current = next
    draft.current = next?.title === untitled ? { ...next, title: '' } : next
    setArticle(draft.current)
    setStatus(undefined)
    setComposing(false)
  }

  function update(changes: Changes) {
    if (!draft.current) return
    const next = { ...draft.current, ...changes }
    draft.current = next
    setArticle(next)
    if (failure && !changed(next, confirmed.current)) setStatus(undefined)
  }

  async function write(snapshot: Article, manual: boolean) {
    const { id, title, content, version } = snapshot
    setStatus({ state: 'saving', mode: manual ? 'manual' : 'auto' })
    try {
      const saved = await request<Article>(`/api/documents/${id}`, 'PUT', {
        title: title.trim() || untitled, content, version,
      })
      // 保存期间仍可输入。只合并服务端版本，不能用旧请求的正文覆盖新输入。
      confirmed.current = saved
      draft.current = { ...draft.current!, version: saved.version, updatedAt: saved.updatedAt }
      setArticle(draft.current)
      onSaved(saved)
      setStatus({ state: 'saved', savedAt: Date.now() })
      return true
    } catch (error) {
      const { message, status } = error as Error & { status?: number }
      setStatus({ state: 'error', message, needsRefresh: status === 409 })
      return false
    } finally {
      pending.current = null
    }
  }

  async function flush(manual = false) {
    // 手动保存也为旧文档生成 HTML。正在进行的保存已经包含完整正文。
    const refreshHTML = manual && !pending.current
    if (pending.current && !await pending.current) return false
    if (!draft.current || (!refreshHTML && !changed(draft.current, confirmed.current))) return true
    if (failure?.needsRefresh) return false
    if (!pending.current) pending.current = write(draft.current, manual)
    return pending.current
  }

  const autoSave = useEffectEvent(() => { void flush() })
  const waiting = dirty && !saving && !failure && !composing
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(autoSave, 1000)
    return () => window.clearTimeout(timer)
  }, [article, waiting])
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(autoSave, 15000)
    function hide() { if (document.hidden) autoSave() }
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [waiting])

  const saveStatus: SaveState | undefined = dirty && !saving && !failure ? { state: 'pending' } : status
  return { article, open, update, flush, saving, dirty, failure, saveStatus, setComposing }
}
