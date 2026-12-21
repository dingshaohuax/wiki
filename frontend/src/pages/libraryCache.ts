import { libraryRevision, request, type Library, type RecentDocument, type Session } from '../api/wiki.ts'

type Snapshot = { revision: number; loadedAt: number }
type Catalog = Library & Snapshot & { view: 'summary' | 'full' }
type RecentList = Snapshot & { query: string; documents: RecentDocument[]; nextCursor: string; pages: number }
type LibraryState = { catalog?: Catalog; recent?: RecentList; tabMinHeight?: string }

// 允许从全站目录进入作者主页再返回，限制每个会话保留的目录数量。
const libraries = new WeakMap<Session, Map<string, LibraryState>>()

export function cachedLibrary(session: Session, username: string) {
  return libraries.get(session)?.get(username)
}

export function rememberLibrary(session: Session, username: string, update: LibraryState) {
  const entries = libraries.get(session) ?? new Map<string, LibraryState>()
  const previous = entries.get(username)
  entries.delete(username)
  entries.set(username, { ...previous, ...update })
  if (entries.size > 3) entries.delete(entries.keys().next().value!)
  libraries.set(session, entries)
}

export function forgetLibrary(session: Session, username: string) {
  libraries.get(session)?.delete(username)
}

export function isFresh(snapshot?: Snapshot) {
  return !!snapshot && snapshot.revision === libraryRevision && Date.now() - snapshot.loadedAt < 60_000
}

export async function loadRecent(username: string, query: string, signal: AbortSignal, previous?: RecentList, more = false) {
  const params = new URLSearchParams()
  if (username) params.set('username', username)
  if (query) params.set('q', query)
  const list: RecentList = more && previous ? { ...previous, documents: [...previous.documents] } : {
    query, revision: libraryRevision, loadedAt: Date.now(), documents: [], nextCursor: '', pages: 0,
  }
  // 刷新时沿新游标读到原页数后一次替换，避免中途回到第一页或拼接新旧分页。
  const pages = more ? list.pages + 1 : previous?.pages ?? 1
  do {
    if (list.nextCursor) params.set('cursor', list.nextCursor)
    const page = await request<Pick<RecentList, 'documents' | 'nextCursor'>>(
      `/api/documents/recent?${params}`, 'GET', undefined, signal,
    )
    list.documents.push(...page.documents)
    list.nextCursor = page.nextCursor
    list.pages++
  } while (list.nextCursor && list.pages < pages)
  return list
}
