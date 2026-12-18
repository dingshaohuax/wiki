import type { DocumentSummary } from '../api/wiki'

export type ArticleMenuItem = Pick<DocumentSummary, 'id' | 'title' | 'parentId'>
export type ArticleBranch = ArticleMenuItem & { children: ArticleBranch[] }

// 地址栏和接口共用同一个分享范围。回到起点时恢复原始分享地址。
export function articleTarget(id: number, root: number) {
  return id === root ? String(id) : `${id}?root=${root}`
}

export function articleTree(items: ArticleMenuItem[], root: number) {
  const nodes = new Map<number, ArticleBranch>()
  for (const item of items) nodes.set(item.id, { ...item, children: [] })
  // 同级顺序由接口确定，父节点不一定先于子节点出现。
  for (const node of nodes.values()) {
    if (node.parentId !== null) nodes.get(node.parentId)?.children.push(node)
  }
  const start = nodes.get(root)
  return start?.parentId === null && start.children.length ? start : undefined
}
