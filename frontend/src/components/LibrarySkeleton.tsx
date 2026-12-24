import type { ReactNode } from 'react'
import { previewOwnProfile } from '../api/homeAction.ts'
import type { Session } from '../api/wiki.ts'
import { readProfilePreview, type ProfilePreview } from '../pages/profilePreview.ts'
import { FilterButtons, LibraryCreate, LibraryFilters } from './LibraryControls.tsx'
import ProfileNav from './ProfileNav.tsx'
import ShareProfile from './ShareProfile.tsx'
import SiteBanner from './SiteBanner.tsx'

export type LibraryPage = 'recent' | 'books' | 'guestbook'

const recentRows = [
  { title: 6, excerpt: 'long', thumbnail: true },
  { title: 12, excerpt: 'medium', thumbnail: true },
  { title: 4, excerpt: 'medium', thumbnail: true },
  { title: 5, excerpt: 'short', thumbnail: true },
  { title: 8, excerpt: 'long', thumbnail: false },
]

export function RecentSkeleton({ searching = false, showAuthor = false }: { searching?: boolean; showAuthor?: boolean }) {
  return <div role="status" aria-label={searching ? '正在查找匹配的文档' : '正在加载文档'}>
    <ul className="recent-docs" aria-hidden="true" aria-busy="true">
      {recentRows.map(({ title, excerpt, thumbnail }) => <li key={title}>
        <div className="recent-entry">
          <h2>
            <span className="skeleton" style={{ width: title + 'em' }} />
            {title > 10 && <span className="skeleton" />}
          </h2>
          <p data-excerpt={excerpt}>
            <span className="skeleton" /><span className="skeleton" /><span className="skeleton" />
          </p>
          <div className="post-meta">
            <span>
              <i className="skeleton" /><span className="skeleton" />
              <i className="skeleton" /><span className="skeleton" />
            </span>
            {showAuthor && <span><span className="skeleton" /></span>}
            <span><i className="skeleton" /><span className="skeleton" /></span>
          </div>
          {thumbnail && <div className="recent-thumbnail skeleton" />}
        </div>
      </li>)}
    </ul>
  </div>
}

function BookSkeleton({ title }: { title: boolean }) {
  return <div className="book">
    <div className="cover skeleton" />
    <div className="book-info">
      {title && <div className="book-title"><span className="skeleton" /></div>}
      <p><span className="skeleton" />{title && <span className="skeleton" />}</p>
    </div>
  </div>
}

export function CatalogSkeleton({ category = false }: { category?: boolean }) {
  return <div className="books book-groups" role="status" aria-label="正在加载知识库" aria-busy="true">
    {(category ? [0] : [0, 1]).map(i => <section className="book-group" key={i} aria-hidden="true">
      {!category && <header>
        <h2><b className="skeleton" /><span className="skeleton" /></h2>
        <div className="markdown-description compact"><span className="skeleton" /></div>
      </header>}
      <BookSkeleton title={i === 0} />
      {category && <BookSkeleton title={false} />}
      <ul className="standalone-docs">
        {[46, 32, 40].map(width => <li key={width}>
          <div className="open-document">
            <span className="skeleton" />
            <span className="skeleton" style={{ width: width + '%' }} />
            <span className="skeleton" />
          </div>
        </li>)}
      </ul>
    </section>)}
  </div>
}

export function GuestbookSkeleton() {
  return <div className="guestbook-skeleton" role="status" aria-label="正在加载留言" aria-busy="true">
    <div className="guestbook-fields">
      <div className="guestbook-name"><span className="skeleton" /><span className="skeleton" /></div>
      <div className="guestbook-email"><span className="skeleton" /></div>
    </div>
    <div className="guestbook-message"><span className="skeleton" /></div>
    <div className="guestbook-tools">
      <span className="skeleton" /><span className="skeleton" /><span className="skeleton guestbook-send" />
    </div>
  </div>
}

// 保持 SiteBanner 与正式内容在同一位置，资料一致时复用图片节点。
export function pendingBanner({ profile, username, preview, description }: {
  profile: boolean; username?: string; preview?: ProfilePreview; description?: ReactNode
}) {
  const share = profile && <ShareProfile username={username} />
  const stats = <div className="stats" aria-hidden="true">
    <span className="skeleton" /><span className="skeleton" /><span className="skeleton" />
  </div>
  if (profile && preview) return <SiteBanner title={preview.nickname} image={preview.banner} profile={preview} profileAction={share}
    subtitle={description ?? (preview.bio && <div className="markdown-description banner">{preview.bio}</div>)}>
    {stats}
  </SiteBanner>
  return <div className="hero" role="status" aria-label={profile ? '正在加载个人资料' : '正在加载知识库信息'} aria-busy="true">
    <div className={profile ? 'hero-text profile-banner' : 'hero-text'}>
      {profile && <span className="profile-avatar skeleton" />}
      <div>
        <div className={profile ? 'profile-title' : 'hero-title'}><span className="skeleton" />{share}</div>
        <div className="markdown-description banner"><span className="skeleton" /></div>
        {stats}
      </div>
    </div>
  </div>
}

export function LibraryNavSkeleton({ category }: { category: boolean }) {
  if (category) return <div className="manage" aria-hidden="true"><span className="back-link skeleton" /></div>
  return <div className="categories" aria-hidden="true">
    <span className="tab"><span className="skeleton" /></span>
    <span className="tab"><span className="skeleton" /></span>
    <span className="tab"><span className="skeleton" /></span>
  </div>
}

export function LibraryContentSkeleton({ page, initial, category, showAuthor }: {
  page: LibraryPage; initial?: boolean; category?: boolean; showAuthor?: boolean
}) {
  if (page === 'recent') return <RecentSkeleton showAuthor={showAuthor} />
  if (page === 'guestbook') return <GuestbookSkeleton />
  return <>
    {initial ? <FilterButtons /> : <LibraryFilters />}
    <CatalogSkeleton category={category} />
  </>
}

export default function LibrarySkeleton({ profile, category, page, username, from, guestbook = true, session }: {
  profile: boolean; category: boolean; page: LibraryPage; username?: string; from?: string; guestbook?: boolean; session?: Session
}) {
  const own = profile && username && (session ? !!session.userId && session.username === username : previewOwnProfile(username))
  return <main className="wrap library">
    {pendingBanner({ profile, username, preview: profile && username ? readProfilePreview(username) : undefined })}
    {profile ? <ProfileNav username={username} page={page} from={from} guestbook={guestbook}>
      {!username ? <template id="initial-create"><LibraryCreate /></template> : own && <LibraryCreate />}
    </ProfileNav>
      : <LibraryNavSkeleton category={category} />}
    {profile && !username
      ? (['recent', 'books', 'guestbook'] as const).map(view =>
        <template key={view} data-view={view}><LibraryContentSkeleton page={view} initial /></template>)
      : <LibraryContentSkeleton page={page} category={category} showAuthor={!profile} />}
  </main>
}
