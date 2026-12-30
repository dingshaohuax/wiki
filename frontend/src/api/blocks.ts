import { request, type Article, type DocumentBlock } from './wiki.ts'

const blockLine = /^[ \t]*:::secret\{([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\}[ \t]*$/
export const blockMarker = new RegExp(blockLine.source, 'gm')

function newBlockId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  // 局域网 HTTP 下没有 randomUUID。
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export const secretBlock = {
  name: 'secret',
  unique: true,
  create: newBlockId,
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

// 源码中的剪切、移动按 ID 关联权限，整块复制得到独立的私密块。
export function syncBlockRefs(markdown: string, blocks: DocumentBlock[] | undefined, removed: Map<string, DocumentBlock>,
  source?: { id: string; content: string }[]) {
  if (!blocks && !markdown.includes(':::secret{')) return
  const ids = source?.map(block => block.id) ?? blockIds(markdown)
  const byId = new Map(blocks?.map(block => [block.id, block]))
  if (blocks?.length === ids.length && ids.every((id, i) =>
    blocks[i].id === id && (!source || blocks[i].content === source[i].content))) return blocks
  const active = new Set(ids)
  for (const [id, block] of byId) {
    if (!active.has(id)) removed.set(id, source ? block : { id, permission: 'hidden', content: block.content })
  }
  return ids.map((id, i) => {
    const previous = byId.get(id) ?? removed.get(id)
    removed.delete(id)
    const content = source?.[i].content ?? previous?.content ?? ''
    if (!previous) return { id, permission: 'hidden' as const, content }
    return previous.content === content ? previous : { ...previous, content }
  })
}

export function blockPayload(blocks?: DocumentBlock[]) {
  return blocks?.map(({ id, content, permission, users, password }) => {
    if (content === undefined) throw new Error('加密块未加载完整，请刷新后重试。')
    return { id, content, permission, password, userIds: users?.map(user => user.id) }
  })
}
