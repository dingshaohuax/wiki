export type LibraryPage = 'recent' | 'books' | 'guestbook'

export function RecentSkeleton({ searching = false }: { searching?: boolean }) {
  return <div role="status" aria-label={searching ? '正在查找匹配的文档' : '正在加载文档'}>
    <ul className="recent-docs" aria-hidden="true" aria-busy="true">
      {[[38, 90], [56, 78], [44, 86], [60, 75], [35, 82]].map(([title, excerpt]) => <li key={title}>
        <div className="recent-entry">
          <h2><span className="skeleton" style={{ width: title + '%' }} /></h2>
          <p><span className="skeleton" style={{ width: excerpt + '%' }} /></p>
          <div className="post-meta"><span className="skeleton" /><span className="skeleton" /></div>
        </div>
      </li>)}
    </ul>
  </div>
}

export function CatalogSkeleton() {
  return <div className="books" role="status" aria-label="正在加载知识库" aria-busy="true">
    {[0, 1, 2, 3].map(i => <div className="book" key={i} aria-hidden="true">
      <div className="cover skeleton" />
      <div className="book-info"><span className="skeleton" style={{ width: '65%' }} /></div>
    </div>)}
  </div>
}

export function GuestbookSkeleton() {
  return <div className="guestbook-skeleton" role="status" aria-label="正在加载留言" aria-busy="true">
    <span className="skeleton" /><span className="skeleton" /><span className="skeleton" />
  </div>
}

export function LibraryHeaderSkeleton({ profile, category }: { profile: boolean; category: boolean }) {
  return <>
    <div className="hero" role="status" aria-label={profile ? '正在加载个人资料' : '正在加载知识库信息'} aria-busy="true">
      <div className={profile ? 'hero-text profile-banner' : 'hero-text'} aria-hidden="true">
        {profile && <span className="profile-avatar skeleton" />}
        <div>
          <div className={profile ? 'profile-title' : 'hero-title'}><span className="skeleton" /></div>
          <div className="markdown-description banner"><span className="skeleton" /></div>
          <div className="stats"><span className="skeleton" /><span className="skeleton" /><span className="skeleton" /></div>
        </div>
      </div>
    </div>
    {category ? <div className="manage" aria-hidden="true"><span className="back-link skeleton" /></div>
      : <div className="categories" aria-hidden="true">
        <span className="tab"><span className="skeleton" /></span>
        <span className="tab"><span className="skeleton" /></span>
        <span className="tab"><span className="skeleton" /></span>
      </div>}
  </>
}

export function LibraryContentSkeleton({ page }: { page: LibraryPage }) {
  if (page === 'recent') return <RecentSkeleton />
  if (page === 'guestbook') return <GuestbookSkeleton />
  return <>
    <div className="library-filters" aria-hidden="true">
      <span className="skeleton" /><span className="skeleton" /><span className="skeleton" />
    </div>
    <CatalogSkeleton />
  </>
}

export default function LibrarySkeleton({ profile, category, page }: {
  profile: boolean; category: boolean; page: LibraryPage
}) {
  return <main className="wrap library">
    <LibraryHeaderSkeleton profile={profile} category={category} />
    <LibraryContentSkeleton page={page} />
  </main>
}
