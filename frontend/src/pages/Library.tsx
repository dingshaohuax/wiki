import { useProfileColor } from '../components/ReaderTheme'
import { useEffect, useLayoutEffect, useState, type MouseEvent, type ReactNode } from 'react'
import useInfiniteScroll from 'react-infinite-scroll-hook'
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from 'react-router'
import {
  LuArrowLeft, LuArrowRight, LuBookOpen, LuBookPlus, LuCheck, LuChevronDown, LuClock3, LuEyeOff, LuFilePenLine, LuFilePlus2,
  LuFileText, LuFolder, LuFolderPlus, LuFolders, LuLockKeyhole, LuPencil, LuShare2,
} from 'react-icons/lu'
import { commentConfig, getLibrary, libraryRevision, permissionOf, profileBooksURL, request, type Library as Catalog, type Session } from '../api/wiki'
import { bookURL, documentURL, guestbookURL } from '../api/paths'
import { isSvgCover } from '../api/upload'
import CatalogDialog, { type Edit } from '../components/CatalogDialog'
import Comments from '../components/Comments'
import { CatalogSkeleton, LibraryContentSkeleton, LibraryHeaderSkeleton, RecentSkeleton, type LibraryPage } from '../components/LibrarySkeleton'
import MarkdownDescription from '../components/MarkdownDescription'
import { useSite } from '../components/Site'
import SiteBanner from '../components/SiteBanner'
import { catalogGroups, type CatalogGroup } from './catalog'
import { syncDocumentPage } from './documentPage'
import { cachedLibrary, forgetLibrary, isFresh, loadRecent, rememberLibrary } from './libraryCache'
import { untitled } from './useDocument'

const filters = [['', '全部'], ['book', '仅手册'], ['document', '仅独立文档']]
const shortDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })

export default function Library({ username, session, search, page, categoryId, dark }: {
  username: string; session: Session; search: string; page: LibraryPage; categoryId?: string; dark: boolean
}) {
  const catalog = page === 'books'
  const guestbook = page === 'guestbook'
  const comments = commentConfig(session)
  const { site, titleSuffix } = useSite()
  const [params, setParams] = useSearchParams()
  const kind = filters.find(([value]) => value === params.get('kind'))?.[0] ?? ''
  const location = useLocation()
  const navigate = useNavigate()
  const from = location.pathname + location.search
  const booksLink = (id?: number) => username ? profileBooksURL(username, id, search) + (kind ? '&kind=' + kind : '')
    : (id ? `/category/${id}` : '/books') + location.search
  const [data, setData] = useState(() => cachedLibrary(session, username)?.catalog)
  const [loadError, setLoadError] = useState('')
  const [creationError, setCreationError] = useState('')
  const [edit, setEdit] = useState<Edit & { locations?: Catalog }>()
  const [creating, setCreating] = useState(false)
  const [tabMinHeight, setTabMinHeight] = useState(() => cachedLibrary(session, username)?.tabMinHeight)
  const [attempt, setAttempt] = useState(0)
  const reload = () => setAttempt(n => n + 1)
  // 同一作者的栏目共用横幅和统计。首次进入知识库才补齐目录，切回其他栏目时继续复用。
  const view = catalog ? 'full' : data?.view ?? 'summary'
  useEffect(() => {
    setLoadError('')
    const saved = cachedLibrary(session, username)?.catalog
    if (saved?.view === view && isFresh(saved)) return
    const controller = new AbortController()
    const revision = libraryRevision
    getLibrary(username, view, controller.signal).then(result => {
      if (controller.signal.aborted) return
      const next = { ...result, view, revision, loadedAt: Date.now() }
      rememberLibrary(session, username, { catalog: next })
      setData(next)
    }).catch(e => {
      if (controller.signal.aborted) return
      if (e.status === 401 || e.status === 403 || e.status === 404) {
        forgetLibrary(session, username)
        setData(undefined)
      }
      setLoadError(e.message)
    })
    return () => controller.abort()
  }, [session, username, page, categoryId, view, attempt])
  useEffect(() => { setCreationError('') }, [page, attempt])
  useProfileColor(data?.profile?.themeColor)
  useLayoutEffect(() => {
    if (!username) return
    document.title = (data?.profile?.nickname || username) + (guestbook ? '的留言板' : '') + titleSuffix
  }, [username, data?.profile?.nickname, guestbook, titleSuffix])
  useLayoutEffect(() => {
    if (username) return () => syncDocumentPage()
  }, [username, guestbook])

  const mine = !!session.userId && session.userId === data?.profile?.id
  const published = page === 'recent'
  const q = search.trim().toLowerCase()
  // 「最近」列表可与主页统计并行请求，统计返回后保留同一份分页状态。
  const recent = published && <RecentDocuments key={q} session={session} username={username} query={q} from={from} mine={mine} pendingProfile={!data} />
  const error = loadError || creationError
  const failure = error && <div className="notice" role="alert">{error} <button className="btn" onClick={reload}>重试</button></div>
  if (!data) return failure || <main className="wrap library">
    <LibraryHeaderSkeleton profile={!!username && !categoryId} category={!!categoryId} />
    {recent || <LibraryContentSkeleton page={page} />}
  </main>
  const hasCatalog = data.view === 'full'
  const { categories, books, standalone, profile, stats } = data
  const active = categories.find(c => c.id === Number(categoryId))
  const bannerProfile = active ? undefined : profile
  const collection = active ? books.filter(b => b.categoryId === active.id) : books
  const documents = active ? standalone.filter(d => d.categoryId === active.id) : standalone
  const total = stats?.documents ?? collection.reduce((n, b) => n + b.documentCount, documents.length)
  const groups = catalog && hasCatalog ? catalogGroups({
    categories: active ? [active] : categories, books: collection, standalone: documents,
  }, q, kind, mine) : []

  function filter(value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set('kind', value)
    else next.delete('kind')
    setParams(next, { replace: true, preventScrollReset: true })
  }

  // 目标栏目或加载占位可能不足一屏，至少保留点击时可见的高度，避免浏览器把滚动位置截到页顶。
  function switchTab(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const top = event.currentTarget.closest('main')!.getBoundingClientRect().top
    const minHeight = window.scrollY ? `calc(100dvh - ${top}px)` : undefined
    setTabMinHeight(minHeight)
    rememberLibrary(session, username, { tabMinHeight: minHeight })
  }
  const tab = { className: 'tab', onClick: switchTab }

  async function startCreation(kind: 'book' | 'document') {
    if (creating) return
    setCreationError('')
    setCreating(true)
    try {
      if (kind === 'book') {
        // 从主页新建手册时再取分类选项和默认排序。
        const locations = hasCatalog ? undefined : await getLibrary(username, 'locations')
        setEdit({ kind, locations })
        return
      }
      const doc = await request<{ id: number }>('/api/documents', 'POST', {
        title: untitled, content: '', categoryId: active?.id,
      })
      await navigate(`/article/${doc.id}?edit=1`, { state: { from } })
    } catch (e) {
      setCreationError((e as Error).message)
    } finally {
      setCreating(false)
    }
  }

  function renderStat(icon: ReactNode, count: number, label: string) {
    return bannerProfile ? <span><b>{count}</b> {label}</span> : <span>{icon}{count} {label}</span>
  }

  function renderBook(b: Catalog['books'][number]) {
    const Title = active || !categories.length ? 'h2' : 'h3'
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
          {!profile && !b.categoryId && <span className="book-author">@{b.username}</span>}
        </div>
      </Link>
      {mine && <button className="icon-btn edit-book" title="编辑手册" aria-label={`编辑手册「${b.title}」`}
        onClick={() => setEdit({ kind: 'book', item: b })}><LuPencil /></button>}
    </article>
  }

  function renderDocument(d: Catalog['standalone'][number]) {
    const url = '/article/' + d.id
    const editURL = url + '?edit=1'
    return <li key={d.id}>
      <Link className="open-document" to={d.visible ? url : editURL} state={{ from }}>
        <LuFileText aria-hidden />
        <span>{d.title}</span>
        {!d.visible && <LuEyeOff aria-label="隐藏" title="隐藏" />}
        {d.passwordProtected && <LuLockKeyhole aria-label="密码访问" title="密码访问" />}
        {!profile && !d.categoryId && <small>@{d.username}</small>}
        <time dateTime={d.updatedAt}> {shortDate.format(new Date(d.updatedAt))}</time>
      </Link>
      {mine && <Link className="icon-btn" title="编辑文档" aria-label={`编辑文档「${d.title}」`}
        to={editURL} state={{ from }}><LuPencil /></Link>}
    </li>
  }

  function renderGroup({ category: c, books, standalone }: CatalogGroup) {
    const author = !profile && c && (books[0] || standalone[0])?.username
    const preview = !active && c && !q && (books.length > 4 || standalone.length > 5)
    return <section key={c?.id ?? 0} className="book-group">
      {!active && (c || categories.length > 0) && <header>
        <h2>
          {c ? <Link aria-label={`查看分类「${c.name}」`} to={booksLink(c.id)}>{c.name}</Link> : '未分类'}
          {!!books.length && <span>{books.length} 本</span>}
          {!!standalone.length && <span>{standalone.length} 篇</span>}
          {author && <Link className="author" to={'/' + author}>@{author}</Link>}
          {preview && <Link className="back-link" to={booksLink(c.id)}>查看全部<LuArrowRight /></Link>}
        </h2>
        {c && <MarkdownDescription content={c.description} variant="compact" />}
      </header>}
      {(preview ? books.slice(0, 4) : books).map(renderBook)}
      {!!standalone.length && <ul className="standalone-docs" aria-label="独立文档">
        {(preview ? standalone.slice(0, 5) : standalone).map(renderDocument)}
      </ul>}
    </section>
  }

  const write = () => startCreation('document')
  const create = mine && <div className="library-create">
    <button className="btn primary" disabled={creating} onClick={write}><LuFilePenLine />写文档</button>
    <button className="btn primary" disabled={creating} popoverTarget="library-new" aria-label="新建" title="新建">
      <LuChevronDown />
    </button>
    <div id="library-new" className="reader-menu" popover="auto" role="group" aria-label="新建"
      onClick={e => e.currentTarget.hidePopover()}>
      <button onClick={write}><LuFilePlus2 />新建文档</button>
      <button onClick={() => startCreation('book')}><LuBookPlus />新建手册</button>
      {!active && <button onClick={() => setEdit({ kind: 'category' })}><LuFolderPlus />新建分类</button>}
    </div>
  </div>
  return <main className="wrap library" style={{ minHeight: categoryId ? undefined : tabMinHeight }}>
    <SiteBanner title={active?.name ?? profile?.nickname ?? site?.name ?? '知识库'}
      subtitle={active?.description ?? profile?.bio ?? ''}
      image={active?.cover ?? profile?.banner} category={!!active} profile={bannerProfile}
      profileAction={username && !categoryId && <ShareProfile username={username} />}>
      <div className="stats">
        {!active && renderStat(<LuFolders />, stats?.categories ?? categories.length, '个分类')}
        {renderStat(<LuBookOpen />, stats?.books ?? collection.length, '本手册')}
        {renderStat(<LuFileText />, total, '篇文档')}
      </div>
    </SiteBanner>
    {categoryId ? <nav aria-label="分类导航" className="manage">
      <Link className="back-link" to={booksLink()}><LuArrowLeft />返回知识库</Link>
      {mine && active && <button className="btn" onClick={() => setEdit({ kind: 'category', item: active })}><LuPencil />编辑分类</button>}
      {active && create}
    </nav> : username ? <nav aria-label="个人主页导航" className="categories">
      <Link {...tab} aria-current={published ? 'page' : undefined} to={published ? from : '/' + username}>最近</Link>
      <Link {...tab} aria-current={catalog ? 'page' : undefined} to={catalog ? from : profileBooksURL(username)}>知识库</Link>
      {(comments || guestbook) && <NavLink {...tab} to={guestbookURL(username)}>留言板</NavLink>}
      {create}
    </nav> : <nav aria-label="知识库导航" className="categories">
      {!session.userId && <NavLink className="tab" end to="/">首页</NavLink>}
      <NavLink {...tab} to={page === 'recent' ? from : '/recent'}>最近</NavLink>
      <NavLink {...tab} to={page === 'books' ? from : '/books'}>知识库</NavLink>
      {(comments || guestbook) && <NavLink {...tab} to="/guestbook">留言板</NavLink>}
      {session.username && <Link className="back-link" to={'/' + session.username}>我的主页<LuArrowRight /></Link>}
    </nav>}
    {catalog && (!categoryId || active) && <div role="group" aria-label="内容类型" className="library-filters">
      {filters.map(([value, label]) => <button key={value} aria-pressed={kind === value} onClick={() => filter(value)}>{label}</button>)}
    </div>}
    {failure}
    {mine && page === 'recent' && !q && !total ? <LibraryStatus icon="document" title="开始写第一篇文档">
      <button className="btn" disabled={creating} onClick={write}><LuFilePlus2 />新建文档</button>
    </LibraryStatus> : recent}
    {guestbook && (comments
      ? <Comments {...comments} dark={dark} guestbookOwner={profile} />
      : <p className="notice">留言板暂未开放。</p>)}
    {catalog && !hasCatalog ? !loadError && <CatalogSkeleton />
      : categoryId && !active ? <LibraryStatus icon="book" title="这个分类暂不可见" />
      : catalog && <>
        <section aria-label="知识库" className="books book-groups">{groups.map(renderGroup)}</section>
        {!groups.some(g => g.books.length || g.standalone.length) && <LibraryStatus
          icon={q ? 'search' : kind === 'document' ? 'document' : 'book'}
          title={q ? '没有找到匹配的内容' : kind ? (kind === 'book' ? '暂无手册' : '暂无独立文档') : '暂无手册或独立文档'}>
          {q ? <p>换个关键词试试。</p> : mine && <p>点击「写文档」开始写作，或展开菜单新建手册。</p>}
        </LibraryStatus>}
      </>}
    {edit && <CatalogDialog edit={edit} data={edit.locations ?? data} selected={active?.id} close={() => setEdit(undefined)}
      done={id => {
        setEdit(undefined)
        void navigate(edit.item ? booksLink(id) : profileBooksURL(username, id), { replace: true })
        if (view === 'full') reload()
      }} />}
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

function LibraryStatus({ icon, title, children }: {
  icon: keyof typeof statusIcons; title: string; children?: ReactNode
}) {
  return <div className="empty" role="status">
    <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 36 36"
      fill="none" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round">
      {statusIcons[icon]}
      {icon === 'search' && <path d="M12.5 12.5l6 6m0-6-6 6" />}
    </svg>
    <h2>{title}</h2>
    {children}
  </div>
}

const createdTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})

function RecentDocuments({ session, username, query, from, mine, pendingProfile }: {
  session: Session; username: string; query: string; from: string; mine: boolean; pendingProfile: boolean
}) {
  const [list, setList] = useState(() => {
    const saved = cachedLibrary(session, username)?.recent
    return saved?.query === query ? saved : undefined
  })
  const [pending, setPending] = useState<'refresh' | 'more' | undefined>(() => isFresh(list) ? undefined : 'refresh')
  const [error, setError] = useState('')
  const docs = list?.documents ?? []
  const cursor = list?.nextCursor
  const loading = !!pending && !error
  const [infiniteRef] = useInfiniteScroll({
    loading, hasNextPage: !!cursor, onLoadMore: load, disabled: !!error,
  })

  function load() {
    setPending(pending ?? 'more')
    setError('')
  }
  useEffect(() => {
    if (!loading) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      loadRecent(username, query, controller.signal, list, pending === 'more').then(next => {
        if (controller.signal.aborted) return
        rememberLibrary(session, username, { recent: next })
        setList(next)
        setPending(undefined)
      }).catch(e => {
        if (!controller.signal.aborted) setError(e.message)
      })
    }, query && !list ? 250 : 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [session, username, query, list, pending, loading])

  if (!docs.length && !error) {
    if (pendingProfile || (!list && loading)) return <RecentSkeleton searching={!!query} />
    return <LibraryStatus icon={query ? 'search' : 'document'} title={query ? '没有找到匹配的文档' : '暂无公开文档'}>
      {mine && !query && <Link className="btn" to={profileBooksURL(username)}>查看我的知识库</Link>}
    </LibraryStatus>
  }
  return <>
    <ul className="recent-docs" aria-label="最近">
      {docs.map(d => {
        const url = d.bookPath ? documentURL(d.username, d.bookPath, d.slug || d.id) : '/article/' + d.id
        const cover = d.bookCover
        const image = d.image || cover
        return <li key={d.id}>
          <Link className="recent-entry" to={url} state={{ from, chapterId: d.id }}>
            <h2>{d.title}</h2>
            {d.excerpt && <p>{d.excerpt}</p>}
            <div className="post-meta">
              <span>
                {d.categoryName && <><LuFolder title="分类" />{d.categoryName}<span className="meta-separator" aria-hidden>.</span></>}
                {d.bookPath ? <><LuBookOpen title="手册" />{d.bookTitle}</> : <><LuFileText />独立文档</>}
              </span>
              {!username && <span>@{d.username}</span>}
              <time dateTime={d.createdAt}><LuClock3 />创建于 {createdTime.format(new Date(d.createdAt))}</time>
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
    {(cursor || pending === 'more' || error) && <div className="notice" role="status" ref={infiniteRef}>
      {loading ? '正在加载文档…' : <>{error} <button className="btn" onClick={load}>{error ? '重试' : '加载更多'}</button></>}
    </div>}
  </>
}
