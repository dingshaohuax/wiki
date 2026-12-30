import { request, type Article, type DocumentBlock } from './wiki.ts'

export const blockMarker = /^[ \t]*:::(?:secret|wiki-block)\{([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\}[ \t]*$/gm

export function blockIds(markdown: string) {
  return Array.from(markdown.matchAll(blockMarker), match => match[1])
}

export function expandBlocks(markdown: string, blocks: DocumentBlock[] = []) {
  const byId = new Map(blocks.map(block => [block.id, block.content]))
  return markdown.replace(blockMarker, (_, id) => byId.get(id) ?? '')
}

export async function loadBlocks(article: Article, signal?: AbortSignal): Promise<Article> {
  if (!blockIds(article.content).length) return article
  const { blocks, version } = await request<{ blocks: DocumentBlock[]; version: number }>(
    `/api/documents/${article.id}/blocks`, 'GET', undefined, signal)
  if (version !== article.version) {
    throw Object.assign(new Error('文档已更新，请刷新后重试。'), { status: 409 })
  }
  // 在可视化编辑和源码编辑共用的入口转换旧占位符，保留原有空白和换行。
  const content = article.content.includes(':::wiki-block{')
    ? article.content.replace(blockMarker, line => line.replace(':::wiki-block{', ':::secret{'))
    : article.content
  return { ...article, content, blocks }
}

// 作者导出当前草稿。读者点击查看源码或下载时重新向后端确认权限和解锁状态。
export async function visibleArticle(article: Article, signal?: AbortSignal): Promise<Article> {
  if (!blockIds(article.content).length) return article
  const { blocks, ...doc } = article.blocks ? article : await loadBlocks(article, signal)
  return { ...doc, content: expandBlocks(doc.content, blocks), visible: false }
}

// 可视化撤销可能还原已经删除的引用，保留同一编辑会话中的内容，按私密块恢复。
export function syncBlockRefs(markdown: string, blocks: DocumentBlock[] | undefined, removed: Map<string, string>) {
  if (!blocks && !markdown.includes(':::')) return
  const ids = blockIds(markdown)
  const byId = new Map(blocks?.map(block => [block.id, block]))
  const active = new Set(ids)
  if (ids.length === byId.size && ids.length === active.size && ids.every(id => byId.has(id))) return blocks
  for (const [id, block] of byId) {
    if (!active.has(id)) removed.set(id, block.content ?? '')
  }
  return ids.map(id => byId.get(id) ?? { id, permission: 'hidden' as const, content: removed.get(id) ?? '' })
}

export function blockPayload(blocks?: DocumentBlock[]) {
  return blocks?.map(({ id, content, permission, users, password }) => {
    if (content === undefined) throw new Error('加密块未加载完整，请刷新后重试。')
    return { id, content, permission, password, userIds: users?.map(user => user.id) }
  })
}
