import { parseMarkdownBlocks, serializeMarkdownBlock } from '@dingshaohuax/md-editor/markdown'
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
  content: 'markdown' as const,
  create: () => ({ id: newBlockId() }),
  onDuplicate: () => ({ id: newBlockId() }),
}

export function blockReference(id: string) {
  return `:::secret{${id}}`
}

export function isBlockId(id?: string): id is string {
  return !!id && blockLine.test(blockReference(id))
}

// 内部引用只由 Wiki 生成。手写或粘贴的同形文本按字面保留。
export function escapeReferences(text: string) {
  return text.replace(blockMarker, line => line.replace(':::', '\\:::'))
}

// 只把有权展示的引用转换成空容器。正文在解析后填入对应节点，避免外层
// 未闭合的代码围栏等语法把私密内容吞进公开段落。
export function visualBlockMarkdown(markdown: string, blocks?: { id: string }[]) {
  if (!markdown.includes(':::secret{')) return markdown
  const visible = new Set(blocks?.map(block => block.id))
  const lines = markdown.split(/\r\n?|\n/)
  const shells = new Map<string, string>()
  const output: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const id = blockLine.exec(lines[i])?.[1]
    if (!id) {
      output.push(lines[i])
    } else if (visible.has(id)) {
      const shell = serializeMarkdownBlock({ name: secretBlock.name, attrs: { id }, content: '' })
      shells.set(shell, blockReference(id))
      if (output.at(-1)?.trim()) output.push('')
      output.push(shell)
      if (lines[i + 1]?.trim()) output.push('')
    } else if (!lines[i + 1]?.trim()) i++
  }
  const text = output.join('\n')
  // 被代码块等包裹的引用不会成为容器，保持原始单行以便继续编辑和保存。
  if (!shells.size) return text
  for (const { raw } of parseMarkdownBlocks(text, [secretBlock])) shells.delete(raw)
  return shells.size ? output.map(line => shells.get(line) ?? line).join('\n') : text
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

// 两种编辑模式都提供完整块正文。移动和撤销按 ID 恢复权限，副本沿用新块默认权限。
export function syncBlockRefs(blocks: DocumentBlock[] | undefined, removed: Map<string, DocumentBlock>,
  source: { id: string; content: string }[] = []) {
  if (!blocks && !source.length) return
  if (blocks?.length === source.length && source.every(({ id, content }, i) =>
    blocks[i].id === id && blocks[i].content === content)) return blocks
  const byId = new Map(blocks?.map(block => [block.id, block]))
  const active = new Set(source.map(block => block.id))
  for (const [id, block] of byId) {
    if (!active.has(id)) removed.set(id, block)
  }
  return source.map(({ id, content }) => {
    const previous = byId.get(id) ?? removed.get(id)
    removed.delete(id)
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
