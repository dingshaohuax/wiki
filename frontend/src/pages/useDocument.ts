import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { blockPayload, syncBlockRefs } from '../api/blocks'
import { request, type Article, type DocumentBlock } from '../api/wiki'
import type { SourceBlock } from '../components/source/sourceBlocks'

export const untitled = '未命名文档'
type Changes = Partial<Pick<Article, 'title' | 'content' | 'blocks'>> & { sourceBlocks?: SourceBlock[] }
export type SaveState =
  | { state: 'pending' }
  | { state: 'saving'; mode: 'auto' | 'manual' }
  | { state: 'saved'; savedAt: number }
  | { state: 'error'; message: string; needsRefresh: boolean }

function changed(draft?: Article, saved?: Article) {
  return !!draft && !!saved && ((draft.title.trim() || untitled) !== saved.title || draft.content !== saved.content || draft.blocks !== saved.blocks)
}

export default function useDocument(onSaved: (article: Article) => void) {
  const [article, setArticle] = useState<Article>()
  const [status, setStatus] = useState<SaveState>()
  const failure = status?.state === 'error' ? status : undefined
  const saving = status?.state === 'saving'
  const [composing, setComposing] = useState(false)
  const removed = useRef(new Map<string, DocumentBlock>())
  const draft = useRef<Article>(undefined)
  const confirmed = useRef<Article>(undefined)
  const pending = useRef<Promise<boolean>>(null)
  const dirty = changed(article, confirmed.current)

  function open(next?: Article) {
    removed.current.clear()
    confirmed.current = next
    draft.current = next?.title === untitled ? { ...next, title: '' } : next
    setArticle(draft.current)
    setStatus(undefined)
    setComposing(false)
  }

  // 解锁只刷新当前只读页面，不产生草稿，也不覆盖切章后的内容。
  function reveal(next: Article) {
    if (draft.current?.id === next.id && draft.current.version === next.version &&
      !pending.current && !changed(draft.current, confirmed.current)) open(next)
  }

  function update({ sourceBlocks, ...changes }: Changes) {
    if (!draft.current) return
    const next = { ...draft.current, ...changes }
    if (changes.content !== undefined) next.blocks = syncBlockRefs(next.content, next.blocks, removed.current, sourceBlocks)
    draft.current = next
    setArticle(next)
    if (failure && !changed(next, confirmed.current)) setStatus(undefined)
  }

  function updateBlock(id: string, changes: Partial<DocumentBlock>) {
    const blocks = draft.current?.blocks
    if (blocks?.some(b => b.id === id)) update({ blocks: blocks.map(b => b.id === id ? { ...b, ...changes } : b) })
  }

  async function write(snapshot: Article, manual: boolean) {
    const { id, title, content, version } = snapshot
    // 已提交删除的块不再有密码哈希，之后粘贴或撤销时按私密块恢复。
    for (const [id, block] of removed.current) {
      if (block.permission === 'password' && !block.password) removed.current.set(id, { id, content: block.content, permission: 'hidden' })
    }
    setStatus({ state: 'saving', mode: manual ? 'manual' : 'auto' })
    try {
      const saved = await request<Article>(`/api/documents/${id}`, 'PUT', {
        title: title.trim() || untitled, content, version, blocks: blockPayload(snapshot.blocks),
      })
      // 保存期间仍可输入。只合并服务端版本，不能用旧请求的正文覆盖新输入。
      // 新密码只提交一次。保存期间输入的新密码留给下一次提交。
      const passwords = new Map(snapshot.blocks?.filter(b => b.password).map(b => [b.id, b.password]))
      function clearPasswords(blocks?: DocumentBlock[]) {
        if (!passwords.size) return blocks
        return blocks?.map(b => b.password && passwords.get(b.id) === b.password ? { ...b, password: undefined } : b)
      }
      saved.blocks = clearPasswords(snapshot.blocks)
      confirmed.current = saved
      const blocks = draft.current!.blocks === snapshot.blocks ? saved.blocks : clearPasswords(draft.current!.blocks)
      draft.current = { ...draft.current!, blocks, version: saved.version, updatedAt: saved.updatedAt }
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
    const inFlight = pending.current
    if (inFlight && !await inFlight) return false
    if (!draft.current) return true
    // 手动保存会核对服务端版本。刚完成的保存已核对过，无需重复提交。
    if ((!manual || inFlight) && !changed(draft.current, confirmed.current)) return true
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
  return { article, open, update, updateBlock, reveal, flush, saving, dirty, failure, saveStatus, setComposing }
}
