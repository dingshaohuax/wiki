import { useEffect, useState } from 'react'
import useInfiniteScroll from 'react-infinite-scroll-hook'
import {
  LuArrowRight, LuBookOpen, LuBookPlus, LuChevronRight, LuClock3, LuFileText, LuFolder, LuFolderPlus, LuFolders,
  LuLayoutGrid, LuList, LuLockKeyhole, LuPencil, LuSearchX,
} from 'react-icons/lu'
import { request, type Library as Catalog, type RecentDocument } from '../api/wiki'
import CatalogDialog, { type Edit } from '../components/CatalogDialog'

export type LibraryView = number | 'recent'

export default function Library({ admin, search, view, select }: {
  admin: boolean; search: string; view: LibraryView; select: (view: LibraryView) => void
}) {
  const [data, setData] = useState<Catalog>()
  const [error, setError] = useState('')
  const [list, setList] = useState(false)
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
  const recent = view === 'recent'
  const active = categories.find(c => c.id === view)
  const collection = active ? books.filter(b => b.categoryId === active.id) : books
  const q = search.trim().toLowerCase()
  const matches = collection.filter(b => (b.title + '\n' + b.description).toLowerCase().includes(q))
  const total = collection.reduce((n, b) => n + b.documentCount, 0)

  return <main className="wrap library">
    <section className={`hero${active?.cover ? ' custom' : ''}`}>
      {active?.cover && <img alt="" className="hero-image" src={active.cover} />}
      <div className="hero-text">
        <h1>{active?.name ?? '我的知识库'}</h1>
        <p>{active ? active.description : '记录技术与生活，整理一路上的思考。'}</p>
        <div className="stats">
          {!active && <span><LuFolders />{categories.length} 个分类</span>}
          <span><LuBookOpen />{collection.length} 本手册</span>
          <span><LuFileText />{total} 篇文档</span>
        </div>
      </div>
    </section>
    {admin && <div className="manage">
      <button className="btn" onClick={() => setEdit({ kind: 'category' })}><LuFolderPlus />新建分类</button>
      {active && <button className="btn" onClick={() => setEdit({ kind: 'category', item: active })}><LuPencil />编辑分类</button>}
      <button className="btn primary" disabled={!categories.length} onClick={() => setEdit({ kind: 'book' })}><LuBookPlus />新建手册</button>
    </div>}
    <div className="tools">
      <nav aria-label="知识库导航" className="categories">
        <button aria-pressed={recent} onClick={() => select('recent')}>最近发布</button>
        <button aria-pressed={!recent && !active} onClick={() => select(0)}>全部手册</button>
        {categories.map(c => <button key={c.id} aria-pressed={active?.id === c.id} onClick={() => select(c.id)}>{c.name}</button>)}
      </nav>
      {!recent && <div className="layouts">
        <button className="icon-btn" aria-pressed={!list} title="网格视图" aria-label="网格视图" onClick={() => setList(false)}><LuLayoutGrid /></button>
        <button className="icon-btn" aria-pressed={list} title="列表视图" aria-label="列表视图" onClick={() => setList(true)}><LuList /></button>
      </div>}
    </div>
    {error && <div className="notice" role="alert">{error} <button className="btn" onClick={load}>重试</button></div>}
    {recent ? <RecentDocuments key={q} query={q} /> : <section aria-label="手册" className={list ? 'books rows' : 'books'}>
      {matches.map(b => {
        const category = categories.find(c => c.id === b.categoryId)
        return <article className="book" key={b.id}>
          <a href={`/book/${b.path}`} className="open-book">
            <div className="cover">
              {b.cover && <img alt="" src={b.cover} onError={e => { e.currentTarget.hidden = true }} key={b.cover} />}
              {!b.visible && <span className="private"><LuLockKeyhole />私密</span>}
            </div>
            <div className="book-info">
              <h2>{b.title}</h2>
              <p>{b.description}</p>
              <div className="book-footer">
                <span><LuFolder />{category?.name}</span>
                <span><LuFileText />{b.documentCount} 篇</span>
                <LuChevronRight className="go" />
              </div>
            </div>
          </a>
          {admin && <button className="icon-btn edit-book" title="编辑手册" aria-label={`编辑手册「${b.title}」`}
            onClick={() => setEdit({ kind: 'book', item: b })}><LuPencil /></button>}
        </article>
      })}
    </section>}
    {!recent && !matches.length && <div className="empty">
      {q ? <LuSearchX /> : <LuBookOpen />}
      <h2>{q ? '没有找到匹配的手册' : admin ? '还没有手册' : '暂无公开手册'}</h2>
      {q ? <p>换个关键词，或在全部手册中搜索。</p> : admin && <p>{categories.length ? '点击「新建手册」开始整理文档。' : '从新建一个分类开始。'}</p>}
    </div>}
    {edit && <CatalogDialog edit={edit} data={data} selected={active?.id} close={() => setEdit(undefined)}
      done={id => { setEdit(undefined); select(id); load() }} />}
  </main>
}

const publishedTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})

function RecentDocuments({ query }: { query: string }) {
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
        return <li key={d.id}>
          <a href={`/book/${d.bookPath}/${encodeURIComponent(d.slug || d.id)}`}>
            <h2>{d.title}</h2>
            {d.excerpt && <p>{d.excerpt}</p>}
            <div className="post-meta">
              <span><LuBookOpen />{d.bookTitle}</span>
              <time dateTime={date}><LuClock3 />{d.createdAt || d.version === 1 ? '发布于' : '更新于'} {publishedTime.format(new Date(date))}</time>
              <span className="read-more">阅读全文<LuArrowRight /></span>
            </div>
          </a>
        </li>
      })}
    </ul>
    {(cursor || loading || error) && <div className="notice" role="status" ref={infiniteRef}>
      {loading ? '正在加载文档…' : <>{error} <button className="btn" onClick={load}>{error ? '重试' : '加载更多'}</button></>}
    </div>}
  </>
}
