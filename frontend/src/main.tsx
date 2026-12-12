import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LuArrowLeft, LuLogOut, LuSearch, LuUserRound, LuX } from 'react-icons/lu'
import { request, type Session } from './api/wiki'
import Library, { type LibraryView } from './pages/Library'
import Login from './components/Login'
import ReaderSkeleton from './components/ReaderSkeleton'
import ReaderTheme, { readTheme } from './components/ReaderTheme'
import './style.css'
import './pages/reader.css'

const Reader = lazy(() => import('./pages/Reader'))
const book = location.pathname.match(/^\/book\/([a-z0-9-]+)(?:\/([^/]+))?\/?$/)
const params = new URLSearchParams(location.search)

function App() {
  const [theme, setTheme] = useState(readTheme)
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState('')
  const [login, setLogin] = useState(false)
  const [view, setView] = useState<LibraryView>(
    params.has('category') ? Number(params.get('category')) : params.get('view') === 'books' ? 0 : 'recent'
  )
  const [search, setSearch] = useState('')
  const searchLabel = view === 'recent' ? '搜索文档' : '搜索手册'
  const input = useRef<HTMLInputElement>(null)

  function select(next: LibraryView) {
    if ((view === 'recent') !== (next === 'recent')) setSearch('')
    setView(next)
    history.replaceState(null, '', next === 'recent' ? '/' : next ? `/?category=${next}` : '/?view=books')
  }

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

  async function logout() {
    if (!confirm('确定退出登录？请先保存正在编辑的文档。')) return
    try {
      await request('/api/auth/logout', 'POST')
      location.replace('/')
    } catch (e) {
      alert((e as Error).message)
    }
  }

  return <>
    <header className={book ? 'site-header reader-header' : 'site-header'}>
      <div className="wrap topbar">
        <a href="/" className="brand"><img alt="" src="/logo.svg" />知屿 <span>Wiki</span></a>
        {book
          ? <><a href="/" className="back-link" aria-label="返回知识库"><LuArrowLeft /><span>知识库</span></a>
              <div className="reader-tools"><div id="reader-controls" /><ReaderTheme theme={theme} onChange={setTheme} /></div></>
          : <label className="search">
              <LuSearch />
              <input ref={input} placeholder={searchLabel + '…'} aria-label={searchLabel} value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') setSearch('') }} />
              {search ? <button className="icon-btn" aria-label="清空搜索" onClick={() => setSearch('')}><LuX /></button> : <kbd>/</kbd>}
            </label>}
        {session?.admin
          ? <button className="btn" title="退出登录" aria-label="退出登录" onClick={logout}><LuLogOut /><span>退出</span></button>
          : session?.loginEnabled && <button className="btn login" onClick={() => setLogin(true)}><LuUserRound />登录</button>}
      </div>
    </header>
    {error && <div className="notice" role="alert">{error} <button className="btn" onClick={() => location.reload()}>重新加载</button></div>}
    {book && !error && <Suspense fallback={<ReaderSkeleton />}>
      {session
        ? <Reader appearance={theme.appearance} path={book[1]} docKey={book[2]} admin={session.admin} />
        : <ReaderSkeleton />}
    </Suspense>}
    {!book && session && <Library admin={session.admin} search={search} view={view} select={select} />}
    {login && <Login close={() => setLogin(false)} />}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
