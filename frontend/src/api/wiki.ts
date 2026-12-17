export type Session = {
  admin: boolean; username?: string; loginEnabled: boolean; passwordEnabled: boolean; passwordNeedsCode?: boolean
  artalkServer?: string; artalkSite?: string; commentAdmin?: boolean
}

export function commentConfig(session?: Session) {
  if (!session?.artalkServer || !session.artalkSite) return
  return { server: session.artalkServer, site: session.artalkSite, canManage: session.commentAdmin }
}

export function commentDraftKey(server: string, site: string, pageKey: string) {
  return 'wiki:comment:' + JSON.stringify([server, site, pageKey])
}

export type SiteSettings = {
  name: string; brand: string; title: string; subtitle: string; icon: string; banner: string
}
export type Category = { id: number; name: string; description: string; cover: string }
export type Permission = 'public' | 'hidden' | 'password'
export type Access = { visible: boolean; passwordProtected: boolean }
export function permissionOf(item: Access): Permission {
  return !item.visible ? 'hidden' : item.passwordProtected ? 'password' : 'public'
}
export type Book = Access & {
  id: number; categoryId: number; title: string; description: string; cover: string
  path: string; position: number
}
export type BookSection = { id: number; bookId: number; title: string; position: number }
export type Library = { categories: Category[]; books: (Book & { documentCount: number })[] }
export type RecentDocument = {
  id: number; title: string; slug: string | null; bookTitle: string; bookPath: string; excerpt: string; image?: string
  createdAt: string | null; updatedAt: string; version: number
}
export type DocumentSummary = Access & {
  id: number; bookId: number; title: string; position: number; updatedAt: string; version: number
  parentId: number | null; sectionId: number | null; slug: string | null; locked?: boolean
}
export type DocumentNode = DocumentSummary & { children: DocumentNode[] }
export type DocumentPlacement = 'before' | 'after' | 'inside'
export type Article = DocumentSummary & { content: string }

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
  return res.status === 204 ? undefined as T : res.json()
}
