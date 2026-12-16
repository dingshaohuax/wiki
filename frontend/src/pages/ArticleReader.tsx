import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Editor, { type EditorTheme } from '@dingshaohuax/md-editor'
import { LuEyeOff } from 'react-icons/lu'
import { request, type Article, type Session } from '../api/wiki'
import Comments from '../components/Comments'
import { UnlockForm } from '../components/Permission'
import ReaderOutline from '../components/ReaderOutline'
import ReaderSkeleton, { DocumentSkeleton } from '../components/ReaderSkeleton'
import { StandaloneTools } from '../components/ReaderTools'
import { useSite } from '../components/Site'
import { finishReaderBoot, syncDocumentPage } from './documentPage'
import { MobileOutline, ReaderHeading, useReaderNavigation } from './readerNavigation'

type ArticleView = {
  article?: Article
  public: boolean
  locked?: { scope: 'book' | 'document'; id: number }
}
type Props = { id: string; appearance: EditorTheme; session?: Session }

export default function ArticleReader({ id, appearance, session }: Props) {
  const { titleSuffix } = useSite()
  const [view, setView] = useState<ArticleView>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const voteButton = useRef<HTMLButtonElement>(null)
  const { connectEditor, outline, setOutline, anchor, setAnchor, previewBody,
    panel, closePanel, toggleOutline, jump } = useReaderNavigation()
  const article = view?.article
  const locked = view?.locked
  const pending = !outline || !!previewBody
  const commentsServer = view?.public && !pending ? session?.artalkServer : undefined

  useEffect(() => {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
      setError('这篇文档暂不可见')
      return
    }
    const controller = new AbortController()
    request<ArticleView>(`/api/articles/${id}`, 'GET', undefined, controller.signal).then(setView).catch(e => {
      if (controller.signal.aborted) return
      if ((!e.status || e.status >= 500) && document.getElementById('initial-article')) {
        finishReaderBoot()
        return
      }
      setError(e.status === 404 ? '这篇文档暂不可见' : e.message)
    })
    return () => controller.abort()
  }, [id, attempt])

  useLayoutEffect(() => {
    if (error || locked) {
      syncDocumentPage()
    } else if (article && !pending) {
      syncDocumentPage(view.public ? `/article/${article.id}` : undefined, article.title)
    }
  }, [article, pending, error, locked, view])
  useEffect(() => {
    if (error || locked) document.title = '独立阅读' + titleSuffix
    else if (article && !pending) document.title = article.title + titleSuffix
  }, [article, pending, error, locked, titleSuffix])
  useLayoutEffect(() => () => syncDocumentPage(), [])

  async function unlock(password: string) {
    if (!locked || busy) return
    setBusy(true)
    setPasswordError('')
    try {
      await request(`/api/${locked.scope}s/${locked.id}/unlock`, 'POST', { password })
      // 重新检查整条权限链，下一步仍可能要解锁上级或本文。
      setView(undefined)
      setAttempt(n => n + 1)
    } catch (e) {
      setPasswordError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (error) return <main className="reader-feedback" role="alert"><LuEyeOff size={34} /><h1>{error}</h1></main>
  if (locked) return <main className="reader-feedback">
    <UnlockForm scope={locked.scope} busy={busy} error={passwordError} onUnlock={unlock}
      title={locked.scope === 'book' ? '解锁手册' : String(locked.id) === id ? '解锁本文' : '解锁上级文档'} />
  </main>
  if (!article) return <ReaderSkeleton standalone />

  return <main className="reader-shell reader-standalone" data-panel={panel}>
    <StandaloneTools article={article} restricted={!view.public} outlineOpen={panel === 'outline'} onToggleOutline={toggleOutline} />
    <nav className="reader-mobile" aria-label="移动端导航">
      <MobileOutline open={panel === 'outline'} onToggle={toggleOutline} heading={outline?.find(h => h.id === anchor)?.title} />
    </nav>
    {panel && <button className="reader-backdrop" aria-label="关闭导航" tabIndex={-1} onClick={closePanel} />}
    <article className="reader-paper" data-md-editor-layout="readonly" aria-busy={pending} inert={!!panel}>
      {pending && <DocumentSkeleton />}
      <div className="reader-document" data-pending={pending || undefined} inert={pending}>
        <ReaderHeading article={article} voteButton={commentsServer ? voteButton : undefined} />
        <div className="reader-body">
          <Editor theme={appearance} defaultValue={article.content} editable={false} scrollMode="page"
            onCreate={({ editor }) => { connectEditor(editor) }}
            onOutlineChange={setOutline} onActiveAnchorChange={setAnchor} />
        </div>
      </div>
      {commentsServer && <Comments server={commentsServer} dark={appearance === 'dark'}
        article={article} voteButton={voteButton} canManage={session?.commentAdmin} />}
    </article>
    <ReaderOutline items={previewBody ? undefined : outline} activeId={anchor}
      mobileOpen={panel === 'outline'} jump={pending ? undefined : jump} />
  </main>
}
