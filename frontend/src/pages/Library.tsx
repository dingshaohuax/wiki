import { useEffect, useState } from 'react'
import useInfiniteScroll from 'react-infinite-scroll-hook'
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router'
import {
  LuArrowLeft, LuBookOpen, LuBookPlus, LuClock3, LuEyeOff, LuFileText, LuFolderPlus, LuFolders,
  LuLockKeyhole, LuPencil, LuSearchX,
} from 'react-icons/lu'
import { permissionOf, request, type Library as Catalog, type RecentDocument, type Session } from '../api/wiki'
import CatalogDialog, { type Edit } from '../components/CatalogDialog'
import Comments from '../components/Comments'

export default function Library({ session, search, page, dark }: {
  session: Session; search: string; page: 'recent' | 'books' | 'guestbook'; dark: boolean
}) {
  const { admin, artalkServer } = session
  const { categoryId } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const from = location.pathname + location.search
  const booksLink = (id?: number) => (id ? `/category/${id}` : '/books') + (page === 'books' ? location.search : '')
  const [data, setData] = useState<Catalog>()
  const [error, setError] = useState('')
  const [edit, setEdit] = useState<Edit>()
  function load() {
    setError('')
    request<Catalog>('/api/library').then(setData).catch(e => setError(e.message))
  }
  useEffect(load, [])

  if (!data) return <div className="notice" role="status">
    {error || '正在加载知识库…'} {error && <button className="btn" onClick={load}>重试</button>}
  </div>
  const { categories, books } = data
  const active = categories.find(c => c.id === Number(categoryId))
  const collection = active ? books.filter(b => b.categoryId === active.id) : books
  const q = search.trim().toLowerCase()
  const matches = q ? collection.filter(b => (b.title + '\n' + b.description).toLowerCase().includes(q)) : collection
  const total = collection.reduce((n, b) => n + b.documentCount, 0)
  const groups = new Map<number, Catalog['books']>()
  if (page === 'books' && !active) {
    for (const c of categories) groups.set(c.id, [])
    for (const b of matches) groups.get(b.categoryId)?.push(b)
  }

  function renderBook(b: Catalog['books'][number]) {
    const Title = active ? 'h2' : 'h3'
    const permission = permissionOf(b)
    return <article className="book" key={b.id}>
      <Link to={`/book/${b.path}`} state={{ from }} className="open-book">
        <div className="cover">
          {b.cover && <img alt="" src={b.cover} onError={e => { e.currentTarget.hidden = true }} key={b.cover} />}
          {permission === 'hidden' && <span className="book-access"><LuEyeOff aria-hidden />隐藏</span>}
          {permission === 'password' && <span className="book-access"><LuLockKeyhole aria-hidden />密码访问</span>}
        </div>
        <div className="book-info">
          <Title className="book-title">{b.title}</Title>
          <p>{b.description}</p>
        </div>
      </Link>
      {admin && <button className="icon-btn edit-book" title="编辑手册" aria-label={`编辑手册「${b.title}」`}
        onClick={() => setEdit({ kind: 'book', item: b })}><LuPencil /></button>}
    </article>
  }

  return <main className="wrap library">
    <section className={`hero${active?.cover ? ' custom' : ''}`}>
      {active?.cover && <img alt="" className="hero-image" src={active.cover} />}
      <div className="hero-text">
        <h1>{active?.name ?? '丁的知识库'}</h1>
        <p>{active ? active.description : '记录技术与生活，整理一路上的思考。'}</p>
        <div className="stats">
          {!active && <span><LuFolders />{categories.length} 个分类</span>}
          <span><LuBookOpen />{collection.length} 本手册</span>
          <span><LuFileText />{total} 篇文档</span>
        </div>
      </div>
    </section>
    {categoryId ? <nav aria-label="分类导航" className="manage">
      <Link className="back-link" to={booksLink()}><LuArrowLeft />返回全部手册</Link>
      {admin && active && <button className="btn" onClick={() => setEdit({ kind: 'category', item: active })}><LuPencil />编辑分类</button>}
    </nav> : <nav aria-label="知识库导航" className="categories">
      <NavLink className="tab" to={page === 'recent' ? from : '/recent'}>最近发布</NavLink>
      <NavLink className="tab" to={booksLink()}>全部手册</NavLink>
      {(artalkServer || page === 'guestbook') && <NavLink className="tab" to="/guestbook">留言板</NavLink>}
      {admin && <NavLink className="tab" to="/admin/cleanup" state={{ from }}>资源清理</NavLink>}
    </nav>}
    {admin && page === 'books' && !categoryId && <div className="manage">
      <button className="btn" onClick={() => setEdit({ kind: 'category' })}><LuFolderPlus />新建分类</button>
      <button className="btn primary" disabled={!categories.length} onClick={() => setEdit({ kind: 'book' })}><LuBookPlus />新建手册</button>
    </div>}
    {error && <div className="notice" role="alert">{error} <button className="btn" onClick={load}>重试</button></div>}
    {page === 'recent' && <RecentDocuments key={q} query={q} from={from} books={books} />}
    {page === 'guestbook' && (artalkServer
      ? <Comments server={artalkServer} dark={dark} canManage={session.commentAdmin} />
      : <p className="notice">留言板暂未开放。</p>)}
    {page === 'books' && <section aria-label="手册" className={active ? 'books' : 'books book-groups'}>
      {active ? matches.map(renderBook) : categories.map(c => {
        const group = groups.get(c.id) ?? []
        if (!group.length && (!admin || q)) return null
        return <section key={c.id} className="book-group" aria-labelledby={`category-${c.id}`}>
          <header>
            <h2 id={`category-${c.id}`}>
              <Link aria-label={`查看分类「${c.name}」`} to={booksLink(c.id)}>
                {c.name}
              </Link>
              <span>{group.length} 本</span>
            </h2>
            {c.description && <p>{c.description}</p>}
          </header>
          {group.map(renderBook)}
        </section>
      })}
    </section>}
    {page === 'books' && !matches.length && <div className="empty">
      {q ? <LuSearchX /> : <LuBookOpen />}
      <h2>{q ? '没有找到匹配的手册' : admin ? '还没有手册' : '暂无可见手册'}</h2>
      {q ? <p>换个关键词，或在全部手册中搜索。</p> : admin && <p>
        {categoryId ? '请到「全部手册」新建手册。' : categories.length ? '点击「新建手册」开始整理文档。' : '从新建一个分类开始。'}
      </p>}
    </div>}
    {edit && <CatalogDialog edit={edit} data={data} selected={active?.id} close={() => setEdit(undefined)}
      done={id => { setEdit(undefined); void navigate(booksLink(id), { replace: true }); load() }} />}
  </main>
}

const publishedTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})

function RecentDocuments({ query, from, books }: { query: string; from: string; books: Catalog['books'] }) {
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

  if (!docs.length && !loading && !error) return <div className="empty">
    {query ? <LuSearchX /> : <LuFileText />}
    <h2>{query ? '没有找到匹配的文档' : '暂无公开文档'}</h2>
  </div>
  return <>
    <ul className="recent-docs" aria-label="最近发布">
      {docs.map(d => {
        const date = d.createdAt ?? d.updatedAt
        const cover = books.find(b => b.path === d.bookPath)?.cover
        const image = d.image || cover
        return <li key={d.id}>
          <Link to={`/book/${d.bookPath}/${encodeURIComponent(d.slug || d.id)}`} state={{ from, chapterId: d.id }}>
            <h2>{d.title}</h2>
            {d.excerpt && <p>{d.excerpt}</p>}
            <div className="post-meta">
              <span><LuBookOpen />{d.bookTitle}</span>
              <time dateTime={date}><LuClock3 />{d.createdAt || d.version === 1 ? '发布于' : '更新于'} {publishedTime.format(new Date(date))}</time>
            </div>
            {image && <img key={image} src={image} alt="" loading="lazy" referrerPolicy="no-referrer"
              onError={({ currentTarget }) => {
                if (cover && currentTarget.getAttribute('src') !== cover) currentTarget.src = cover
                else currentTarget.hidden = true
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
