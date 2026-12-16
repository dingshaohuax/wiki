import type { DocumentNode, DocumentPlacement, DocumentSummary } from '../api/wiki'

export type Move = { id: number; targetId: number; placement: DocumentPlacement }

export function normalizeSlug(value: string) {
  return value.trim().normalize('NFC').toLowerCase().normalize('NFC')
}

export function findChapter(documents: DocumentSummary[], key?: string) {
  if (!key) return documents[0]
  const slug = normalizeSlug(key)
  return documents.find(d => String(d.id) === slug || d.slug === slug)
}

// 从根章节到本文，依次检查还未解锁的密码及上级限制。
export function chapterPath(documents: DocumentSummary[], chapter?: DocumentSummary) {
  if (!chapter) return []
  const path = [chapter]
  if (chapter.parentId) {
    const byId = new Map(documents.map(d => [d.id, d]))
    let parent = byId.get(chapter.parentId)
    while (parent && path.length < documents.length) {
      path.push(parent)
      parent = parent.parentId ? byId.get(parent.parentId) : undefined
    }
  }
  return path.reverse()
}

export function flatten(nodes: DocumentNode[]) {
  const ordered: DocumentNode[] = []
  function visit(node: DocumentNode) {
    ordered.push(node)
    node.children.forEach(visit)
  }
  nodes.forEach(visit)
  return ordered
}

export function documentTree(items: DocumentSummary[], moves: Move[] = []) {
  const roots: DocumentNode[] = []
  const nodes = new Map<number, DocumentNode>()
  for (const doc of items.slice().sort((a, b) => a.position - b.position || a.id - b.id)) {
    nodes.set(doc.id, { ...doc, children: [] })
  }

  function siblings(node: DocumentNode) {
    return node.parentId ? nodes.get(node.parentId)?.children ?? roots : roots
  }
  for (const node of nodes.values()) siblings(node).push(node)

  // 在最近一次服务端结果上重放仍在排队的移动，单次失败不会撤销其他操作。
  for (const { id, targetId, placement } of moves) {
    const node = nodes.get(id)
    const target = nodes.get(targetId)
    if (!node || !target || flatten([node]).includes(target)) continue
    const from = siblings(node)
    from.splice(from.indexOf(node), 1)
    if (placement === 'inside') {
      node.parentId = target.id
      target.children.push(node)
    } else {
      node.parentId = target.parentId
      const to = siblings(target)
      to.splice(to.indexOf(target) + Number(placement === 'after'), 0, node)
    }
  }
  return roots
}
