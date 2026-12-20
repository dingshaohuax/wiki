import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Link, Navigate, ScrollRestoration, useLocation, useParams, useSearchParams } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { LuArrowLeft, LuCircleCheck, LuSearch, LuX } from 'react-icons/lu'
import { request, type Session } from './api/wiki'
import { finishReaderBoot, syncDocumentPage } from './pages/documentPage'
import AccountMenu from './components/AccountMenu'
import AuthDialog from './components/AuthDialog'
import DocumentSettingsDialog from './components/DocumentSettingsDialog'
import PasswordDialog from './components/PasswordDialog'
import ReaderSkeleton from './components/ReaderSkeleton'
import ReaderTheme, { readTheme } from './components/ReaderTheme'
import { SiteBrand, SiteProvider, useSite } from './components/Site'

const Library = lazy(() => import('./pages/Library'))
const Reader = lazy(() => import('./pages/Reader'))
const ArticleReader = lazy(() => import('./pages/ArticleReader'))
const Cleanup = lazy(() => import('./pages/Cleanup'))
const Settings = lazy(() => import('./pages/Settings'))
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

function Home() {
  const { search, hash } = useLocation()
  const params = new URLSearchParams(search)
  const category = Number(params.get('category'))
  const books = params.has('category') || params.get('view') === 'books'
  if (!books && !params.has('view')) return <App page="home" />
  const pathname = category > 0 && Number.isSafeInteger(category) ? `/category/${category}` : books ? '/books' : '/recent'
  params.delete('category')
  params.delete('view')
  return <Navigate replace to={{ pathname, search: params.toString(), hash }} />
}

function App({ page: route }: { page: 'home' | 'recent' | 'books' | 'book' | 'article' | 'guestbook' | 'cleanup' | 'settings' | 'users' | 'profile' }) {
  const { username = '', path, id = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const page = username && route === 'recent' && (params.has('category') || params.get('view') === 'books') ? 'books' : route
  const { state } = useLocation()
  const { site, titleSuffix } = useSite()
  const standalone = page === 'article'
  const reading = page === 'book' || standalone
  const managing = page === 'cleanup' || page === 'settings' || page === 'users' || page === 'profile'
  const [theme, setTheme] = useState(readTheme)
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState('')
  const [account, setAccount] = useState<'auth' | 'security' | 'documents' | { saved: string }>()
  const brandClicks = useRef({ count: 0, last: 0 })
  const articleRoot = params.get('root') || id
  const search = params.get('q') ?? ''
  const searchLabel = page === 'books' ? '搜索手册' : username ? '搜索文档' : '搜索文档、手册、作者'
  const input = useRef<HTMLInputElement>(null)

  function handleBrandClick(e: MouseEvent<HTMLAnchorElement>) {
    if (!session?.loginEnabled || session.userId || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const clicks = brandClicks.current
    clicks.count = e.timeStamp - clicks.last > 1000 ? 1 : clicks.count + 1
    clicks.last = e.timeStamp
    if (clicks.count > 1) e.preventDefault()
    if (clicks.count === 5) {
      clicks.count = 0
      setAccount('auth')
    }
  }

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
    const title = { home: '首页', recent: '最近发布', books: '全部手册', book: '手册', article: '独立阅读',
      guestbook: '留言板', cleanup: '资源清理', settings: '站点设置', users: '用户管理', profile: '个人资料' }
    document.title = title[page] + titleSuffix
  }, [page, username, titleSuffix])

  useEffect(() => {
    request<Session>('/api/session').then(setSession).catch(e => setError(e.message))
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

  const brand = <SiteBrand icon={site?.icon} name={site?.brand ?? 'Wiki'} />
  return <>
    <ScrollRestoration />
    <header className={reading ? 'site-header reader-header' : 'site-header'}>
      <div className={reading ? 'reader-wrap topbar' : 'wrap topbar'}>
        {standalone ? <div className="brand">{brand}</div>
          : <Link to="/" className="brand" onClick={handleBrandClick} onBlur={() => { brandClicks.current.count = 0 }}>{brand}</Link>}
        {page === 'book' && <Link to={state?.from ?? '/' + encodeURIComponent(username)} className="back-link" aria-label="返回知识库"><LuArrowLeft /><span>知识库</span></Link>}
        {(page === 'home' || page === 'recent' || page === 'books') && <label className="search">
          <LuSearch />
          <input ref={input} placeholder={searchLabel + '…'} aria-label={searchLabel} value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') setSearch('') }} />
          {search ? <button className="icon-btn" aria-label="清空搜索" onClick={() => setSearch('')}><LuX /></button> : <kbd>/</kbd>}
        </label>}
        <div className="reader-tools">
          {reading && <div id="reader-controls" />}
          <ReaderTheme theme={theme} onChange={setTheme} />
          {!standalone && session && (session.userId
            ? <AccountMenu session={session} onDocuments={() => setAccount('documents')}
              onSecurity={() => setAccount('security')} onLogout={() => setAccount('auth')} />
            : session.loginEnabled && <button className="login" onClick={() => setAccount('auth')}>登录</button>)}
        </div>
      </div>
    </header>
    {/* 单篇接口自行校验访问权限。会话配置不可用时仍能阅读，只略过评论。 */}
    {error && !standalone && <LoadError message={error} />}
    {reading && (standalone || !error) && <Suspense fallback={<ReaderSkeleton standalone={standalone} />}>
      {standalone && id && <ArticleReader key={articleRoot} id={id} root={articleRoot} appearance={theme.appearance} session={session} />}
      {page === 'book' && path && <Reader key={username + '/' + path} appearance={theme.appearance} username={username} path={path} session={session} />}
    </Suspense>}
    {!reading && !managing && session && <Suspense fallback={<progress className="library-progress" aria-label="正在加载知识库" />}>
      <Library key={username} username={username} session={session} search={search} page={page} dark={theme.appearance === 'dark'} />
    </Suspense>}
    {managing && session && ((page === 'profile' ? session.userId : session.admin)
      ? <Suspense fallback={<div className="notice">正在加载…</div>}>
        {page === 'profile' ? <Profile onSaved={({ avatar, nickname }) => {
          setSession({ ...session, avatar, nickname })
          setAccount({ saved: '个人资料已保存' })
        }} /> : page === 'users' ? <Users /> : page === 'cleanup' ? <Cleanup /> : <Settings />}
      </Suspense>
      : <Navigate replace to="/" />)}
    {account === 'auth' && session && <AuthDialog session={session} reading={reading} close={() => setAccount(undefined)} />}
    {account === 'documents' && session?.admin && <DocumentSettingsDialog close={() => setAccount(undefined)}
      onSaved={() => setAccount({ saved: '文档设置已保存' })} />}
    {account === 'security' && session && !!session.userId && <PasswordDialog session={session} close={() => setAccount(undefined)}
      onSaved={updated => {
        setSession(updated)
        setAccount({ saved: '账户设置已保存' })
      }} />}
    {typeof account === 'object' && <div className="account-saved" role="status"><LuCircleCheck />{account.saved}</div>}
  </>
}

const router = createBrowserRouter([
  { path: '/', Component: Home },
  { path: '/recent', element: <App page="recent" /> },
  { path: '/books', element: <App page="books" /> },
  { path: '/category/:categoryId', element: <App page="books" /> },
  { path: '/article/:id', element: <App page="article" />, errorElement: <LoadError /> },
  { path: '/guestbook', element: <App page="guestbook" /> },
  { path: '/guestbook/:username', element: <App page="guestbook" /> },
  { path: '/admin/cleanup', element: <App page="cleanup" /> },
  { path: '/admin/settings', element: <App page="settings" /> },
  { path: '/admin/users', element: <App page="users" /> },
  { path: '/account/profile', element: <App page="profile" /> },
  { path: '/review', element: <Suspense fallback={<div className="notice">正在加载…</div>}><Review /></Suspense> },
  { path: '/:username', element: <App page="recent" /> },
  { path: '/:username/:path/:docKey?', element: <App page="book" />, errorElement: <LoadError /> },
], {
  // 慢启动时用户可能已经在阅读静态正文，保留首次挂载时的滚动位置。
  hydrationData: document.getElementById('initial-article') ? {} : undefined,
})

createRoot(document.getElementById('root')!).render(<SiteProvider><RouterProvider router={router} /></SiteProvider>)
