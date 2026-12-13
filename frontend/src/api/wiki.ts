export type Session = { admin: boolean; loginEnabled: boolean; artalkServer?: string; commentAdmin?: boolean }
export type Category = { id: number; name: string; description: string; cover: string }
export type Book = {
  id: number; categoryId: number; title: string; description: string; cover: string
  path: string; visible: boolean; position: number
}
export type Library = { categories: Category[]; books: (Book & { documentCount: number })[] }
export type RecentDocument = {
  id: number; title: string; slug: string | null; bookTitle: string; bookPath: string; excerpt: string; image?: string
  createdAt: string | null; updatedAt: string; version: number
}
export type DocumentSummary = {
  id: number; bookId: number; title: string; position: number; updatedAt: string; version: number
  parentId: number | null; slug: string | null; visible: boolean
}
export type DocumentNode = DocumentSummary & { children: DocumentNode[] }
export type DocumentPlacement = 'before' | 'after' | 'inside'
export type Article = DocumentSummary & { content: string }

export async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const error = await res.json().catch(() => null)
    throw Object.assign(new Error(error?.detail || '请求失败，请稍后重试'), { status: res.status })
  }
  return res.status === 204 ? undefined as T : res.json()
}

export async function uploadFile(id: number, file: File, signal: AbortSignal) {
  if (!file.size) throw new Error('请选择非空文件。')
  if (file.size > 50 * 1024 * 1024) throw new Error('文件大小不能超过 50 MiB。')
  const extension = file.name.match(/\.[a-z0-9]{1,10}$/i)?.[0].toLowerCase() ?? ''
  const params = new URLSearchParams({ folder: `documents/${id}`, filename: file.name, extension })
  const res = await fetch(`https://editor.dingshaohua.com/api/documents/assets?${params}`, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      // md-editor Playground 的公开上传标识。
      Authorization: 'Bearer md-editor-playground-save',
      'Content-Type': file.type || 'application/octet-stream',
    },
    body: file,
    signal,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.url) throw new Error(data?.error || '附件上传失败，请稍后重试。')
  return data.url
}
