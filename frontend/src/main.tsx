import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Link, Navigate, ScrollRestoration, useLocation, useParams, useSearchParams } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { LuArrowLeft, LuCircleCheck, LuSearch, LuX } from 'react-icons/lu'
import { commentConfig, request, type Session } from './api/wiki'
import { syncHomeAction } from './api/homeAction'
import { scrollKey } from './api/paths'
import { finishReaderBoot, syncDocumentPage } from './pages/documentPage'
import AccountMenu from './components/AccountMenu'
import AuthDialog from './components/AuthDialog'
import LibrarySkeleton from './components/LibrarySkeleton'
import ReaderSkeleton from './components/ReaderSkeleton'
import ReaderTheme, { ThemeContext, useTheme } from './components/ReaderTheme'
import { SiteBrand, SiteProvider, useSite } from './components/Site'

import Landing, { LandingHeader, PendingHomeAction } from './pages/Landing'
import Setup from './pages/Setup'
const Library = lazy(() => import('./pages/Library'))
const Reader = lazy(() => import('./pages/Reader'))
const ArticleReader = lazy(() => import('./pages/ArticleReader'))
const DocumentSettings = lazy(() => import('./pages/DocumentSettings'))
const Cleanup = lazy(() => import('./pages/Cleanup'))
const Settings = lazy(() => import('./pages/Settings'))
const Storage = lazy(() => import('./pages/Storage'))
const Security = lazy(() => import('./pages/Security'))
const Profile = lazy(() => import('./pages/Profile'))
const Users = lazy(() => import('./pages/Users'))
const Review = lazy(() => import('./pages/Review'))

function LoadError({ message = '阅读器加载失败' }: { message?: string }) {
  useLayoutEffect(() => {
    // 启动已失败，无需再等待超时才显示公开正文。
    finishReaderBoot()
  }, [])
  return <div className="notice" role="alert">{message} <button className="btn" onClick={() => location.reload()}>重新加载</button></div>
}

function App({ page: route }: { page: 'home' | 'recent' | 'books' | 'book' | 'article' | 'guestbook' | 'cleanup' | 'documents' | 'settings' | 'users' | 'profile' | 'security' | 'storage' | 'setup' }) {
  const { username = '', path, id = '', categoryId: routeCategory } = useParams()
  const [params, setParams] = useSearchParams()
  const page = username && route === 'recent' && (params.has('category') || params.get('view') === 'books') ? 'books' : route
  const { state, pathname, search: query } = useLocation()
  const { site, titleSuffix } = useSite()
  const home = page === 'home'
  const standalone = page === 'article'
  const reading = page === 'book' || standalone
  const personal = page === 'profile' || page === 'security' || page === 'storage'
  const managing = page === 'documents' || page === 'cleanup' || page === 'settings' || page === 'users' || personal
  const theme = useTheme()
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState('')
  const [account, setAccount] = useState<'auth' | { saved: string }>()
  const articleRoot = params.get('root') || id
  const search = params.get('q') ?? ''
  const searchLabel = page === 'books' ? '搜索手册、独立文档' : username ? '搜索文档' : '搜索文档、手册、作者'
  const input = useRef<HTMLInputElement>(null)

  function setSearch(value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set('q', value)
    else next.delete('q')
    setParams(next, { replace: true, preventScrollReset: true, flushSync: true })
  }

  useLayoutEffect(() => {
    if (document.getElementById('initial-article')) {
      if (reading) return
      syncDocumentPage()
    }
    if (username && !reading) return
    const title = { home: '首页', setup: '站点初始化', recent: '最近', books: '知识库', book: '手册', article: '独立阅读',
      guestbook: '留言板', documents: '文档设置', cleanup: '资源清理', settings: '站点设置', users: '用户管理', profile: '基本资料', security: '账户安全', storage: '存储空间' }
    document.title = title[page] + titleSuffix
  }, [page, username, titleSuffix])

  function loadSession() {
    setError('')
    request<Session>('/api/session').then(current => {
      syncHomeAction(current)
      setSession(current)
    }).catch(e => setError(e.message))
  }

  useEffect(() => {
    loadSession()
    function focusSearch(e: KeyboardEvent) {
      if (e.key === '/' && !document.querySelector('dialog[open]') && input.current && document.activeElement !== input.current) {
        e.preventDefault()
        input.current.focus()
      }
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [])

  useEffect(() => {
    if (typeof account !== 'object') return
    const timer = window.setTimeout(() => setAccount(undefined), 2400)
    return () => window.clearTimeout(timer)
  }, [account])

  if (page === 'setup' || (home && session?.setupRequired)) return <Setup session={session} error={error} />

  const brand = <Link to="/" className="brand"><SiteBrand icon={site?.icon} name={site?.brand ?? 'Wiki'} /></Link>
  const action = session && !session.userId
    ? session.loginEnabled && <button className="login" onClick={() => setAccount('auth')}>{home ? '立即使用' : '登录'}</button>
    : <AccountMenu session={session} onLogout={() => setAccount('auth')} />
  const library = !home && !reading && !managing && !error
  const categoryId = page === 'books' ? (username ? params.get('category') ?? undefined : routeCategory) : undefined
  const libraryLoading = library && <LibrarySkeleton page={page} username={username} profile={!!username && !categoryId}
    category={!!categoryId} from={pathname + query} session={session}
    guestbook={session ? !!commentConfig(session) : document.getElementById('profile-data')?.dataset.guestbook !== 'false'} />

  return <ThemeContext value={theme}>
    <ScrollRestoration getKey={scrollKey} />
    {home && <LandingHeader brand={brand} theme={<ReaderTheme />}
      action={session ? action : <PendingHomeAction retry={error ? loadSession : undefined} />} />}
    {!home && <header className={reading ? 'site-header reader-header' : 'site-header'}>
      <div className={reading ? 'reader-wrap topbar' : 'wrap topbar'}>
        {brand}
        {(page === 'book' || (standalone && (state?.from || session?.username))) &&
          <Link to={state?.from ?? '/' + encodeURIComponent(username || session?.username || '') + '?view=books'}
            className="back-link" aria-label="返回知识库"><LuArrowLeft /><span>知识库</span></Link>}
        {(page === 'recent' || page === 'books') && <label className="search">
          <LuSearch />
          <input ref={input} placeholder={searchLabel + '…'} aria-label={searchLabel} value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') setSearch('') }} />
          {search ? <button className="icon-btn" aria-label="清空搜索" onClick={() => setSearch('')}><LuX /></button> : <kbd>/</kbd>}
        </label>}
        <div className="reader-tools">
          {reading && <div id="reader-controls" />}
          <ReaderTheme />
          {!standalone && action}
        </div>
      </div>
    </header>}
    {/* 单篇接口自行校验访问权限。会话配置不可用时仍能阅读，只略过评论。 */}
    {error && !standalone && !home && <LoadError message={error} />}
    {reading && (standalone || !error) && <Suspense fallback={<ReaderSkeleton standalone={standalone} />}>
      {standalone && id && <ArticleReader key={articleRoot} id={id} root={articleRoot} appearance={theme.appearance} session={session} />}
      {page === 'book' && path && <Reader key={username + '/' + path} appearance={theme.appearance} username={username} path={path} session={session} />}
    </Suspense>}
    {home && <Landing />}
    {library && (session ? <Suspense fallback={libraryLoading}>
      <Library key={username} username={username} session={session} search={search} page={page}
        categoryId={categoryId} dark={theme.appearance === 'dark'} />
    </Suspense> : libraryLoading)}
    {managing && session && ((personal ? session.userId : session.admin)
      ? <Suspense fallback={<div className="notice">正在加载…</div>}>
        {page === 'profile' ? <Profile mode={theme.mode} onModeChange={theme.select} onSaved={({ avatar, username, nickname }) => {
          const updated = { ...session, avatar, username, nickname }
          syncHomeAction(updated)
          setSession(updated)
          setAccount({ saved: '个人资料已保存' })
        }} />
          : page === 'security' ? <Security session={session} onSaved={updated => {
            setSession(updated)
            setAccount({ saved: '密码已保存' })
          }} />
          : page === 'storage' ? <Storage />
          : page === 'users' ? <Users />
          : page === 'cleanup' ? <Cleanup />
          : page === 'documents' ? <DocumentSettings />
          : <Settings />}
      </Suspense>
      : <Navigate replace to="/" />)}
    {account === 'auth' && session && <AuthDialog session={session} close={() => setAccount(undefined)} />}
    {typeof account === 'object' && <div className="account-saved" role="status"><LuCircleCheck />{account.saved}</div>}
  </ThemeContext>
}

const router = createBrowserRouter([
  { path: '/', element: <App page="home" /> },
  { path: '/recent', handle: 'library', element: <App page="recent" /> },
  { path: '/books', handle: 'library', element: <App page="books" /> },
  { path: '/category/:categoryId', handle: 'library', element: <App page="books" /> },
  { path: '/article/:id', element: <App page="article" />, errorElement: <LoadError /> },
  { path: '/guestbook', handle: 'library', element: <App page="guestbook" /> },
  { path: '/guestbook/:username', handle: 'library', element: <App page="guestbook" /> },
  { path: '/admin/setup', element: <App page="setup" /> },
  { path: '/admin/documents', element: <App page="documents" /> },
  { path: '/admin/cleanup', element: <App page="cleanup" /> },
  { path: '/admin/settings', element: <App page="settings" /> },
  { path: '/admin/users', element: <App page="users" /> },
  { path: '/account/security', element: <App page="security" /> },
  { path: '/account/storage', element: <App page="storage" /> },
  { path: '/account/profile', element: <App page="profile" /> },
  { path: '/review', element: <Suspense fallback={<div className="notice">正在加载…</div>}><Review /></Suspense> },
  { path: '/:username', handle: 'library', element: <App page="recent" /> },
  { path: '/:username/:path/:docKey?', element: <App page="book" />, errorElement: <LoadError /> },
], {
  // 慢启动时用户可能已经在阅读静态正文，保留首次挂载时的滚动位置。
  hydrationData: document.getElementById('initial-article') ? {} : undefined,
})

createRoot(document.getElementById('root')!).render(<SiteProvider><RouterProvider router={router} /></SiteProvider>)
