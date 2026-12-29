export const usernamePattern = /[a-z][a-z0-9\-]{0,30}[a-z0-9]/.source

export type Session = {
  userId: number; allowRegistration: boolean; requireApproval: boolean; avatar?: string; nickname?: string
  admin: boolean; username?: string; setupRequired?: boolean; loginEnabled: boolean; passwordEnabled: boolean; passwordNeedsCode?: boolean
  artalkServer?: string; artalkSite?: string; commentAdmin?: boolean
}

export function commentConfig(session?: Session) {
  if (!session?.artalkServer || !session.artalkSite) return
  return { server: session.artalkServer, site: session.artalkSite, userId: session.userId, canManage: session.admin && session.commentAdmin }
}

export function commentDraftKey(server: string, site: string, pageKey: string, userId: number) {
  return 'wiki:comment:' + JSON.stringify([server, site, pageKey, userId])
}

export type SiteSettings = {
  name: string; brand: string; icon: string
  allowRegistration: boolean; requireApproval: boolean
}
export type Profile = {
  themeColor: 'blue' | 'orange' | 'pink' | 'green'
  id: number; username: string; nickname: string; bio: string; avatar: string; banner: string
}
export function profileBooksURL(username: string, category?: number, search?: string) {
  const params = new URLSearchParams(category ? { category: String(category) } : { view: 'books' })
  if (search) params.set('q', search)
  return `/${username}?${params}`
}
export type Category = { id: number; name: string; description: string; cover: string }
export type Permission = 'public' | 'hidden' | 'password'
export type Access = { visible: boolean; passwordProtected: boolean }
export function permissionOf(item: Access): Permission {
  return !item.visible ? 'hidden' : item.passwordProtected ? 'password' : 'public'
}
export type Book = Access & {
  id: number; categoryId: number; title: string; description: string; cover: string
  username: string; path: string; position: number
}
export function bookEndpoint(username: string, path: string) {
  return `/api/books/${encodeURIComponent(path)}?username=${encodeURIComponent(username)}`
}
export type BookSection = { id: number; bookId: number; title: string; position: number }
export type Library = {
  profile?: Profile
  stats?: { categories: number; books: number; documents: number }
  categories: Category[]
  books: (Book & { documentCount: number })[]
  standalone: (DocumentSummary & { username: string })[]
}
export function getLibrary(username: string, view: 'full' | 'summary' | 'locations', signal?: AbortSignal) {
  const params = new URLSearchParams({ view })
  if (username) params.set('username', username)
  return request<Library>(`/api/library?${params}`, 'GET', undefined, signal)
}
export type RecentDocument = {
  id: number; title: string; slug: string | null; username: string; bookTitle: string; bookPath: string; bookCover?: string
  categoryName?: string; excerpt: string; image?: string
  createdAt: string; updatedAt: string
}
export type DocumentSummary = Access & {
  id: number; bookId: number; categoryId?: number; title: string; position: number; updatedAt: string; version: number
  parentId: number | null; sectionId: number | null; slug: string | null; locked?: boolean
}
export type DocumentNode = DocumentSummary & { children: DocumentNode[] }
export type DocumentPlacement = 'before' | 'after' | 'inside'
export type BlockUser = Pick<Profile, 'id' | 'username' | 'nickname'>
export type DocumentBlock = {
  id: string
  permission: 'hidden' | 'password' | 'users'
  content?: string
  users?: BlockUser[]
  password?: string
}
export type Article = DocumentSummary & { content: string; blocks?: DocumentBlock[] }

// 只有写入成功后才需要在返回时重新核对目录和最近列表。
export let libraryRevision = 0

export async function request<T>(url: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method, signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const error = await res.json().catch(() => null)
    throw Object.assign(new Error(error?.detail || '请求失败，请稍后重试'), { status: res.status })
  }
  if (method !== 'GET' && /^\/api\/(documents|books|categories|sections|profile|admin\/users)(?:[/?]|$)/.test(url)) {
    libraryRevision++
  }
  return res.status === 204 ? undefined as T : res.json()
}
