import type { MouseEventHandler, ReactNode } from 'react'
import { Link } from 'react-router'
import { guestbookURL } from '../api/paths.ts'
import { profileBooksURL } from '../api/wiki.ts'
import type { LibraryPage } from './LibrarySkeleton.tsx'

export default function ProfileNav({ username, page, from, guestbook, onSwitch, children }: {
  username?: string; page: LibraryPage; from?: string; guestbook: boolean
  onSwitch?: MouseEventHandler<HTMLAnchorElement>; children?: ReactNode
}) {
  function tab(view: LibraryPage, label: string, path: string) {
    // 构建模板时还没有作者，入口脚本会在首次绘制前补齐链接。
    if (!username) return <a className="tab" data-view={view}>{label}</a>
    const current = page === view
    return <Link className="tab" onClick={onSwitch} aria-current={current ? 'page' : undefined}
      to={current && from && view !== 'guestbook' ? from : path}>{label}</Link>
  }
  const author = encodeURIComponent(username ?? '')
  return <nav aria-label="个人主页导航" className="categories">
    {tab('recent', '最近', '/' + author)}
    {tab('books', '知识库', profileBooksURL(author))}
    {(guestbook || page === 'guestbook') && tab('guestbook', '留言板', guestbookURL(username))}
    {children}
  </nav>
}
