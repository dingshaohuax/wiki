import { useProfileColor } from '../components/ReaderTheme'
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import useInfiniteScroll from 'react-infinite-scroll-hook'
import { Link, NavLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import {
  LuArrowLeft, LuArrowRight, LuBookOpen, LuBookPlus, LuCheck, LuClock3, LuEyeOff, LuFileText, LuFolder, LuFolderPlus, LuFolders,
  LuLockKeyhole, LuPencil, LuShare2,
} from 'react-icons/lu'
import { commentConfig, permissionOf, profileBooksURL, request, type Library as Catalog, type RecentDocument, type Session } from '../api/wiki'
import { bookURL, documentURL, guestbookURL } from '../api/paths'
import { isSvgCover } from '../api/upload'
import CatalogDialog, { type Edit } from '../components/CatalogDialog'
import Comments from '../components/Comments'
import MarkdownDescription from '../components/MarkdownDescription'
import { useSite } from '../components/Site'
import SiteBanner from '../components/SiteBanner'
import { syncDocumentPage } from './documentPage'

export default function Library({ username, session, search, page, dark }: {
  username: string; session: Session; search: string; page: 'recent' | 'books' | 'guestbook'; dark: boolean
}) {
  const catalog = page === 'books'
  const guestbook = page === 'guestbook'
  const comments = commentConfig(session)
  const { site, titleSuffix } = useSite()
  const [params] = useSearchParams()
  const route = useParams()
  const categoryId = catalog ? (username ? params.get('category') : route.categoryId) : undefined
  const location = useLocation()
  const navigate = useNavigate()
  const from = location.pathname + location.search
  const booksLink = (id?: number) => username ? profileBooksURL(username, id, search)
    : (id ? `/category/${id}` : '/books') + location.search
  const [data, setData] = useState<Catalog>()
  const [error, setError] = useState('')
  const [edit, setEdit] = useState<Edit>()
  function load() {
    setError('')
    const query = username ? '?username=' + encodeURIComponent(username) : ''
    request<Catalog>('/api/library' + query).then(setData).catch(e => setError(e.message))
  }
  useEffect(load, [])
  useProfileColor(data?.profile?.themeColor)
  useLayoutEffect(() => {
    if (!username) return
    document.title = (data?.profile?.nickname || username) + (guestbook ? '的留言板' : '') + titleSuffix
  }, [username, data?.profile?.nickname, guestbook, titleSuffix])
  useLayoutEffect(() => {
    if (username) return () => syncDocumentPage()
  }, [username])

  if (!data) return error
    ? <div className="notice" role="alert">{error} <button className="btn" onClick={load}>重试</button></div>
    : <progress className="library-progress" aria-label="正在加载知识库" />
  const { categories, books, profile } = data
  const mine = !!session.userId && session.userId === profile?.id
  const published = page === 'recent'
  const active = categories.find(c => c.id === Number(categoryId))
  const bannerProfile = active ? undefined : profile
  const collection = active ? books.filter(b => b.categoryId === active.id) : books
  const q = search.trim().toLowerCase()
  const matches = catalog && q ? collection.filter(b => (b.title + '\n' + b.description).toLowerCase().includes(q)) : collection
  const total = collection.reduce((n, b) => n + b.documentCount, 0)
  const groups = new Map<number, Catalog['books']>()
  if (catalog && !active) {
    for (const c of categories) groups.set(c.id, [])
    for (const b of matches) groups.get(b.categoryId)?.push(b)
  }

  function renderStat(icon: ReactNode, count: number, label: string) {
    return bannerProfile ? <span><b>{count}</b> {label}</span> : <span>{icon}{count} {label}</span>
  }

  function renderBook(b: Catalog['books'][number]) {
    const Title = active ? 'h2' : 'h3'
    const permission = permissionOf(b)
    return <article className="book" key={b.id}>
      <Link to={bookURL(b.username, b.path)} state={{ from }} className="open-book">
        <div className="cover">
          {b.cover && <img alt="" src={b.cover} data-svg={isSvgCover(b.cover)}
            onError={e => { e.currentTarget.hidden = true }} key={b.cover} />}
          {permission === 'hidden' && <span className="book-access"><LuEyeOff aria-hidden />隐藏</span>}
          {permission === 'password' && <span className="book-access"><LuLockKeyhole aria-hidden />密码访问</span>}
        </div>
        <div className="book-info">
          <Title className="book-title">{b.title}</Title>
          <p>{b.description}</p>
        </div>
      </Link>
      {mine && <button className="icon-btn edit-book" title="编辑手册" aria-label={`编辑手册「${b.title}」`}
        onClick={() => setEdit({ kind: 'book', item: b })}><LuPencil /></button>}
    </article>
  }

  const newCategory = <button className="btn" onClick={() => setEdit({ kind: 'category' })}><LuFolderPlus />新建分类</button>
  const newBook = <button className="btn primary" disabled={!categories.length} onClick={() => setEdit({ kind: 'book' })}>
    <LuBookPlus />新建手册
  </button>
  return <main className="wrap library">
    <SiteBanner title={active?.name ?? profile?.nickname ?? site?.name ?? '知识库'}
      subtitle={active?.description ?? profile?.bio ?? ''}
      image={active?.cover ?? profile?.banner} category={!!active} profile={bannerProfile}
      profileAction={username && !categoryId && <ShareProfile username={username} />}>
      <div className="stats">
        {!active && renderStat(<LuFolders />, categories.length, '个分类')}
        {renderStat(<LuBookOpen />, collection.length, '本手册')}
        {renderStat(<LuFileText />, total, '篇文档')}
      </div>
    </SiteBanner>
    {categoryId ? <nav aria-label="分类导航" className="manage">
      <Link className="back-link" to={booksLink()}><LuArrowLeft />返回全部手册</Link>
      {mine && active && <button className="btn" onClick={() => setEdit({ kind: 'category', item: active })}><LuPencil />编辑分类</button>}
      {mine && active && newBook}
    </nav> : username ? <nav aria-label="个人主页导航" className="categories">
      <Link className="tab" aria-current={published ? 'page' : undefined} to={published ? from : '/' + username}>最近发布</Link>
      <Link className="tab" aria-current={catalog ? 'page' : undefined} to={catalog ? from : profileBooksURL(username)}>全部手册</Link>
      {(comments || guestbook) && <NavLink className="tab" to={guestbookURL(username)}>留言板</NavLink>}
    </nav> : <nav aria-label="知识库导航" className="categories">
      {!session.userId && <NavLink className="tab" end to="/">首页</NavLink>}
      <NavLink className="tab" to={page === 'recent' ? from : '/recent'}>最近发布</NavLink>
      <NavLink className="tab" to={page === 'books' ? from : '/books'}>全部手册</NavLink>
      {(comments || guestbook) && <NavLink className="tab" to="/guestbook">留言板</NavLink>}
      {session.username && <Link className="back-link" to={'/' + session.username}>我的主页<LuArrowRight /></Link>}
    </nav>}
    {mine && catalog && !categoryId && <div className="manage">
      {newCategory}
      {newBook}
    </div>}
    {error && <div className="notice" role="alert">{error} <button className="btn" onClick={load}>重试</button></div>}
    {mine && page === 'recent' && !q && !total ? <LibraryStatus icon="document" title="开始写第一篇文档">
      {books.length ? <Link className="btn" to={booksLink()}>选择手册</Link> : categories.length ? newBook : newCategory}
    </LibraryStatus> : page === 'recent' &&
      <RecentDocuments key={q} catalog={data} username={username} query={q} from={from} />}
    {guestbook && (comments
      ? <Comments {...comments} dark={dark} guestbookOwner={username} guestbookKey={profile?.guestbookKey} />
      : <p className="notice">留言板暂未开放。</p>)}
    {catalog && <section aria-label="手册" className={active ? 'books' : 'books book-groups'}>
      {active ? matches.map(renderBook) : categoryId ? null : categories.map(c => {
        const group = groups.get(c.id) ?? []
        if (!group.length && (!mine || q)) return null
        return <section key={c.id} className="book-group" aria-labelledby={`category-${c.id}`}>
          <header>
            <h2 id={`category-${c.id}`}>
              <Link aria-label={`查看分类「${c.name}」`} to={booksLink(c.id)}>
                {c.name}
              </Link>
              <span>{group.length} 本</span>
              {!profile && group[0] && <Link className="author" to={'/' + group[0].username}>@{group[0].username}</Link>}
            </h2>
            <MarkdownDescription content={c.description} variant="compact" />
          </header>
          {group.map(renderBook)}
        </section>
      })}
    </section>}
    {categoryId && !active ? <LibraryStatus icon="book" title="这个分类暂不可见" />
      : catalog && !matches.length && <LibraryStatus icon={q ? 'search' : 'book'}
      title={q ? '没有找到匹配的手册' : mine ? '还没有手册' : '暂无可见手册'}>
      {q ? <p>换个关键词，或在全部手册中搜索。</p> : mine && <p>
        {categories.length ? '点击「新建手册」开始整理文档。' : '从新建一个分类开始。'}
      </p>}
    </LibraryStatus>}
    {edit && <CatalogDialog edit={edit} data={data} selected={active?.id} close={() => setEdit(undefined)}
      done={id => { setEdit(undefined); void navigate(booksLink(id), { replace: true }); load() }} />}
  </main>
}

function ShareProfile({ username }: { username: string }) {
  const [copied, setCopied] = useState<boolean>()
  const url = location.origin + '/' + username
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(undefined), 2400)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  const label = copied ? '主页链接已复制' : '分享主页'
  return copied === false
    ? <input className="share-profile" aria-label="请手动复制主页链接" readOnly value={url} autoFocus
      onFocus={e => e.currentTarget.select()} onBlur={() => setCopied(undefined)} />
    : <button type="button" className="share-profile" onClick={copy} aria-live="polite" aria-label={label} title={label}>
      {copied ? <LuCheck aria-hidden /> : <LuShare2 aria-hidden />}
    </button>
}

const statusIcons = {
  book: <>
    <path d="M2 10v17c7-1 11 0 16 2.5 5-2.5 10-3.5 16-2.5V10" opacity=".65" />
    <path d="M18 10q-6-4.5-13-3v16q7-1.5 13 3 6-4.5 13-3V7q-7-1.5-13 3Z" fill="currentColor" fillOpacity=".06" />
    <path d="M18 10v16" />
  </>,
  document: <>
    <path d="M5 9v20a3 3 0 0 0 3 3h17" opacity=".55" />
    <path d="M9 7a3 3 0 0 1 3-3h12l7 7v14a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3Z" fill="currentColor" fillOpacity=".06" />
    <path d="M24 4v5a2 2 0 0 0 2 2h5M14 13h5m-5 4h12m-12 4h8" />
  </>,
  search: <>
    <circle cx="15.5" cy="15.5" r="11" fill="currentColor" fillOpacity=".06" />
    <path d="M23.5 23.5l8 8" />
  </>,
}

function LibraryStatus({ icon, title, loading, children }: {
  icon: keyof typeof statusIcons; title: string; loading?: boolean; children?: ReactNode
}) {
  return <div className="empty" role="status" aria-busy={loading}>
    <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 36 36"
      fill="none" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round">
      {statusIcons[icon]}
      {icon === 'search' && !loading && <path d="M12.5 12.5l6 6m0-6-6 6" />}
    </svg>
    <h2>{title}</h2>
    {children}
  </div>
}

const publishedTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})

function RecentDocuments({ catalog, username, query, from }: {
  catalog: Catalog; username: string; query: string; from: string
}) {
  const categoryByBook = useMemo(() => {
    const names = new Map(catalog.categories.map(c => [c.id, c.name]))
    return new Map(catalog.books.map(b => [bookURL(b.username, b.path), names.get(b.categoryId)]))
  }, [catalog])
  const [docs, setDocs] = useState<RecentDocument[]>([])
  const [cursor, setCursor] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [infiniteRef] = useInfiniteScroll({
    loading, hasNextPage: !!cursor, onLoadMore: load, disabled: !!error,
  })

  function load() {
    setLoading(true)
    setError('')
    const params = new URLSearchParams()
    if (username) params.set('username', username)
    if (query) params.set('q', query)
    if (cursor) params.set('cursor', cursor)
    request<{ documents: RecentDocument[]; nextCursor: string }>(`/api/documents/recent?${params}`)
      .then(data => {
        setDocs(prev => prev.concat(data.documents))
        setCursor(data.nextCursor)
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }
  useEffect(() => {
    const timer = setTimeout(load, query ? 250 : 0)
    return () => clearTimeout(timer)
  }, [])

  if (!docs.length && !error) {
    const title = query
      ? (loading ? '正在查找匹配的文档' : '没有找到匹配的文档')
      : (loading ? '正在加载文档' : '暂无公开文档')
    return <LibraryStatus icon={query ? 'search' : 'document'} title={title} loading={loading} />
  }
  return <>
    <ul className="recent-docs" aria-label="最近发布">
      {docs.map(d => {
        const date = d.createdAt ?? d.updatedAt
        const category = categoryByBook.get(bookURL(d.username, d.bookPath))
        const cover = d.bookCover
        const image = d.image || cover
        return <li key={d.id}>
          <Link to={documentURL(d.username, d.bookPath, d.slug || d.id)} state={{ from, chapterId: d.id }}>
            <h2>{d.title}</h2>
            {d.excerpt && <p>{d.excerpt}</p>}
            <div className="post-meta">
              <span>
                {category && <><LuFolder title="分类" />{category}<span className="meta-separator" aria-hidden>.</span></>}
                <LuBookOpen title="手册" />{d.bookTitle}
              </span>
              {!username && <span>@{d.username}</span>}
              <time dateTime={date}><LuClock3 />{d.createdAt || d.version === 1 ? '发布于' : '更新于'} {publishedTime.format(new Date(date))}</time>
            </div>
            {image && <img key={image} src={image} alt="" loading="lazy" referrerPolicy="no-referrer"
              data-svg={image === cover && isSvgCover(image)}
              onError={({ currentTarget }) => {
                if (cover && currentTarget.getAttribute('src') !== cover) {
                  currentTarget.dataset.svg = String(isSvgCover(cover))
                  currentTarget.src = cover
                } else currentTarget.hidden = true
              }} />}
          </Link>
        </li>
      })}
    </ul>
    {(cursor || loading || error) && <div className="notice" role="status" ref={infiniteRef}>
      {loading ? '正在加载文档…' : <>{error} <button className="btn" onClick={load}>{error ? '重试' : '加载更多'}</button></>}
    </div>}
  </>
}
