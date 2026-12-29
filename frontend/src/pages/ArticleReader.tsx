import { lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Editor, { type EditorTheme } from '@dingshaohuax/md-editor'
import { LuEyeOff } from 'react-icons/lu'
import { commentConfig, request, type Article, type Session } from '../api/wiki'
import { loadBlocks } from '../api/blocks'
import { BlockContext, customBlock } from '../components/DocumentBlock'
import DocumentSidebar from '../components/DocumentSidebar'
import Comments from '../components/Comments'
import { UnlockForm } from '../components/Permission'
import ReaderOutline from '../components/ReaderOutline'
import ReaderSkeleton, { DocumentSkeleton } from '../components/ReaderSkeleton'
import { StandaloneTools } from '../components/ReaderTools'
import { useSite } from '../components/Site'
import { articleTarget, articleTree, type ArticleBook, type ArticleMenuItem } from './articleMenu'
import { finishReaderBoot, syncDocumentPage } from './documentPage'
import { MobileChapters, MobileOutline, ReaderMeta, useReaderNavigation } from './readerNavigation'
import { untitled } from './useDocument'

const Reader = lazy(() => import('./Reader'))

type ArticleView = {
  article?: Article
  book?: ArticleBook
  menu?: ArticleMenuItem[]
  public: boolean
  canEdit?: boolean
  username?: string
  categoryName?: string
  locked?: { scope: 'book' | 'document'; id: number }
}
type Props = { id: string; root: string; appearance: EditorTheme; session?: Session }

export default function ArticleReader({ id, root, appearance, session }: Props) {
  const { titleSuffix } = useSite()
  const [view, setView] = useState<ArticleView>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const voteButton = useRef<HTMLButtonElement>(null)
  const { connectEditor, resetOutline, outline, setOutline, anchor, setAnchor, previewBody,
    panel, setPanel, closePanel, toggleOutline, jump } = useReaderNavigation()
  const article = view?.article
  const tree = useMemo(() => view?.menu && articleTree(view.menu, Number(root)), [view?.menu, root])
  const locked = view?.locked
  const pending = !article || !outline || !!previewBody
  const comments = view?.public && !pending ? commentConfig(session) : undefined

  useLayoutEffect(() => {
    // 同一分享内切换时保留菜单和展开状态，正文和权限以新响应为准。
    setView(previous => previous?.menu ? { menu: previous.menu, public: false } : undefined)
    setError('')
    setPasswordError('')
    setPanel('')
    resetOutline(true)
    if (![id, root].every(value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)))) {
      setError('这篇文档暂不可见')
      return
    }
    const controller = new AbortController()
    const target = articleTarget(Number(id), Number(root))
    request<ArticleView>(`/api/articles/${target}`, 'GET', undefined, controller.signal).then(async next => {
      if (next.article) next.article = await loadBlocks(next.article, controller.signal)
      if (!controller.signal.aborted) setView(next)
    }).catch(e => {
      if (controller.signal.aborted) return
      if ((!e.status || e.status >= 500) && document.getElementById('initial-article')) {
        finishReaderBoot()
        return
      }
      setError(e.status === 404 ? '这篇文档暂不可见' : e.message)
    })
    return () => controller.abort()
  }, [id, root, attempt])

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
  if (!article && !tree) return <ReaderSkeleton standalone />
  // 作者在永久链接内直接读写独立文档。手册的单篇分享页始终保留原有只读菜单。
  if (article && !article.bookId && view.canEdit && session?.userId && session.username && session.username === view.username) {
    return <Reader key={article.id} username={session.username} appearance={appearance} session={session}
      standalone={article} categoryName={view.categoryName} />
  }

  // 手册的单篇分享可能没有子章节，仍保留原来的移动导航。
  const standalone = !tree && !article?.bookId
  const mobileOutline = <MobileOutline open={panel === 'outline'} onToggle={toggleOutline}
    heading={outline?.find(h => h.id === anchor)?.title} compact={standalone} />
  return <main className={tree ? 'reader-shell' : 'reader-shell reader-standalone'} data-panel={panel}>
    {article && <StandaloneTools appearance={appearance} article={{ ...article, blocks: undefined }} book={view.book} restricted={!view.public} outlineOpen={panel === 'outline'}
      onToggleOutline={toggleOutline} mobileOutline={standalone && mobileOutline} />}
    {!standalone && <nav className="reader-mobile" aria-label="移动端导航">
      {tree && <MobileChapters open={panel === 'chapters'} setPanel={setPanel} />}
      {mobileOutline}
    </nav>}
    {panel && <button className="reader-backdrop" aria-label="关闭导航" tabIndex={-1} onClick={closePanel} />}
    {tree && <aside className="reader-chapters" id="reader-chapters" inert={panel === 'outline'}>
      <DocumentSidebar label="分享文档" nodes={[tree]} selectedId={Number(id)} mobileOpen={panel === 'chapters'}
        chapterLink={node => ({ to: '/article/' + articleTarget(node.id, tree.id), onClick: closePanel })} />
    </aside>}
    <article className="reader-paper" data-md-editor-layout="readonly" aria-busy={pending} inert={!!panel}>
      {pending && <DocumentSkeleton />}
      {article && <div key={article.id} className="reader-document" data-pending={pending || undefined} inert={pending}>
        <h1 className="reader-title">{article.title.trim() || untitled}</h1>
        <ReaderMeta article={article} voteButton={comments ? voteButton : undefined} />
        <div className="reader-body">
          <BlockContext value={{ article, appearance, reveal: next => setView(prev =>
            prev?.article === article ? { ...prev, article: next } : prev) }}>
            <Editor customBlock={customBlock} theme={appearance} defaultValue={article.content} editable={false} scrollMode="page"
              onCreate={({ editor }) => { connectEditor(editor) }}
              onOutlineChange={setOutline} onActiveAnchorChange={setAnchor} />
          </BlockContext>
        </div>
      </div>}
      {article && comments && <Comments {...comments} dark={appearance === 'dark'} article={article} voteButton={voteButton} />}
    </article>
    <ReaderOutline items={previewBody ? undefined : outline} activeId={anchor}
      mobileOpen={panel === 'outline'} jump={pending ? undefined : jump} />
  </main>
}
