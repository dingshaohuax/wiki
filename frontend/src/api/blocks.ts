import { request, type Article, type DocumentBlock } from './wiki.ts'

const blockLine = /^[ \t]*:::secret\{([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\}[ \t]*$/
export const blockMarker = new RegExp(blockLine.source, 'gm')

export const secretBlock = {
  name: 'secret',
  unique: true,
  parse: (line: string) => blockLine.exec(line)?.[1] ?? null,
  serialize: (id: string) => `:::secret{${id}}`,
}

// Wiki 的占位行可以紧跟列表、引用或带有缩进。只在载入可视化编辑器时
// 隔开这些顶层引用，避免 Markdown 把它们当作上一段的续行或缩进代码。
export function visualBlockMarkdown(markdown: string) {
  if (!markdown.includes(':::secret{')) return markdown
  const lines = markdown.split(/\r\n?|\n/)
  return lines.map((line, i) => {
    const id = secretBlock.parse(line)
    if (!id) return line
    const before = lines[i - 1]?.trim() ? '\n' : ''
    const after = lines[i + 1]?.trim() && !secretBlock.parse(lines[i + 1]) ? '\n' : ''
    return before + secretBlock.serialize(id) + after
  }).join('\n')
}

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
  return { ...article, blocks }
}

// 作者导出当前草稿。读者点击查看源码或下载时重新向后端确认权限和解锁状态。
export async function visibleArticle(article: Article, signal?: AbortSignal): Promise<Article> {
  if (!blockIds(article.content).length) return article
  const { blocks, ...doc } = article.blocks ? article : await loadBlocks(article, signal)
  return { ...doc, content: expandBlocks(doc.content, blocks), visible: false }
}

// 可视化撤销可能还原已经删除的引用，保留同一编辑会话中的内容，按私密块恢复。
export function syncBlockRefs(markdown: string, blocks: DocumentBlock[] | undefined, removed: Map<string, string>) {
  if (!blocks && !markdown.includes(':::secret{')) return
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
