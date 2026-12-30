import { parseMarkdownBlocks } from '@dingshaohuax/md-editor/markdown'
import { request, type Article, type DocumentBlock } from './wiki.ts'

const blockLine = /^[ \t]*:::secret\{([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\}[ \t]*$/
const blockMarker = new RegExp(blockLine.source, 'gm')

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

export function secretContainers(markdown: string) {
  return markdown.includes(':::') && markdown.includes('secret') ? parseMarkdownBlocks(markdown, [secretBlock]) : []
}

type BlockDocument = Pick<Article, 'content' | 'blocks'>
type Container = ReturnType<typeof secretContainers>[number]

// 仅按原生解析器识别的顶层容器处理。代码示例、转义行等普通 Markdown 保留原样。
function project({ content, blocks }: BlockDocument, replace: (node: Container, block: DocumentBlock) => string,
  plain: (text: string) => string = text => text) {
  if (!blocks?.length) return plain(content)
  const byId = new Map(blocks.map(block => [block.id, block]))
  const used = new Set<string>()
  const parts: string[] = []
  let offset = 0
  for (const node of secretContainers(content)) {
    const block = byId.get(node.attrs.id)
    if (!block) continue
    if (used.has(block.id)) return
    parts.push(plain(content.slice(offset, node.from)), replace(node, block))
    used.add(block.id)
    offset = node.to
  }
  // 预期存在的块未被解析到时，不能把未拆分的正文提交到主文档或剪贴板。
  if (used.size !== blocks.length) return
  parts.push(plain(content.slice(offset)))
  return parts.join('')
}

export function withoutBlocks(article: BlockDocument) {
  return project(article, () => '') ?? ''
}

export function expandBlocks(article: BlockDocument) {
  return project(article, (node, block) => block.locked ? '' : node.content ?? '')
}

// 只核对读取结果，避免未闭合的代码围栏把服务端返回的块变成普通正文。
// 作者在已打开的草稿中删除或修改围栏仍按正常编辑处理。
export function checkBlockContent(article: BlockDocument) {
  if (article.blocks?.length && project(article, () => '', () => '') === undefined) {
    throw new Error('文档中的加密块未能完整加载，请检查 Markdown 围栏。')
  }
}

// 解锁或读者导出时使用同一份最新的正文和权限，避免混用两个版本。
export async function refreshArticle(article: Article, signal?: AbortSignal) {
  const next = await request<Article>(`/api/documents/${article.id}`, 'GET', undefined, signal)
  if (next.id !== article.id || next.version !== article.version) {
    throw Object.assign(new Error('文档已更新，请刷新后重试。'), { status: 409 })
  }
  checkBlockContent(next)
  return next
}

// 读者主动查看源码或导出时重新核对权限。作者草稿和刚读取的其他章节直接使用。
export async function visibleArticle(article: Article, signal?: AbortSignal, refresh = true): Promise<Article> {
  const source = refresh ? await refreshArticle(article, signal) : article
  const content = expandBlocks(source)
  if (content === undefined) throw new Error('加密块与文档内容不一致，请检查块的分隔行。')
  const { blocks, ...doc } = article
  return {
    ...doc, content,
    visible: doc.visible && source.visible && !source.blocks?.length && !blocks?.length,
  }
}

// 只同步权限。移动和撤销按 ID 恢复原来的权限，副本使用新块的默认权限。
export function syncBlockRefs(blocks: DocumentBlock[] | undefined, removed: Map<string, DocumentBlock>, ids: string[]) {
  if (!blocks && !ids.length) return
  if (blocks?.length === ids.length && ids.every((id, i) => blocks[i].id === id)) return blocks
  const byId = new Map(blocks?.map(block => [block.id, block]))
  const active = new Set(ids)
  for (const [id, block] of byId) {
    if (!active.has(id)) removed.set(id, block)
  }
  return ids.map(id => {
    const previous = byId.get(id) ?? removed.get(id)
    removed.delete(id)
    return previous ?? { id, permission: 'hidden' as const }
  })
}

// 两种编辑模式都保留完整 Markdown，只有提交时转换成数据库单行引用和独立块正文。
export function blockPayload(article: BlockDocument) {
  const blocks: { id: string; content: string; permission: DocumentBlock['permission']; password?: string; userIds?: number[] }[] = []
  const content = project(article, (node, { id, permission, password, users, locked }) => {
    if (locked || node.content === undefined) throw new Error('加密块未加载完整，请刷新后重试。')
    blocks.push({ id, permission, password, content: escapeReferences(node.content), userIds: users?.map(user => user.id) })
    return blockReference(id)
  }, escapeReferences)
  if (content === undefined) throw new Error('加密块与文档内容不一致，请检查块的分隔行。')
  return { content, blocks: article.blocks ? blocks : undefined }
}
