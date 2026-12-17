import type { BookSection, DocumentNode, DocumentPlacement, DocumentSummary } from '../api/wiki'

export type SectionNode = BookSection & { documents: DocumentNode[] }
export type OutlineItem = DocumentNode | SectionNode
type ItemType = 'section' | 'document'
type Positioned = Pick<DocumentSummary, 'position' | 'id'>
export type Move = {
  id: number; sourceType?: ItemType
  targetId: number; targetType?: ItemType
  placement: DocumentPlacement
}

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

// 阅读、翻页和导出只遍历文档，分组本身不增加文档层级。
export function rootDocuments(outline: OutlineItem[]) {
  return outline.flatMap(item => 'documents' in item ? item.documents : [item])
}

function byPosition(a: Positioned, b: Positioned) {
  return a.position - b.position || a.id - b.id
}

export function documentTree(items: DocumentSummary[], sections: BookSection[] = [], moves: Move[] = []) {
  const groups = new Map<number, SectionNode>()
  for (const section of sections) groups.set(section.id, { ...section, documents: [] })
  const roots: OutlineItem[] = [...groups.values()]
  const nodes = new Map<number, DocumentNode>()
  for (const doc of items.slice().sort(byPosition)) {
    nodes.set(doc.id, { ...doc, children: [] })
  }

  function siblings(node: OutlineItem): OutlineItem[] {
    if ('documents' in node) return roots
    if (node.parentId) return nodes.get(node.parentId)?.children ?? roots
    return node.sectionId ? groups.get(node.sectionId)?.documents ?? roots : roots
  }
  for (const node of nodes.values()) siblings(node).push(node)
  roots.sort(byPosition)

  // 在最近一次服务端结果上重放仍在排队的移动，单次失败不会撤销其他操作。
  for (const { id, sourceType, targetId, targetType, placement } of moves) {
    const node = sourceType === 'section' ? groups.get(id) : nodes.get(id)
    const target = targetType === 'section' ? groups.get(targetId) : nodes.get(targetId)
    if (!node || !target || node === target) continue
    if ('documents' in node) {
      if (placement === 'inside' || siblings(target) !== roots) continue
    } else if ('children' in target && flatten([node]).includes(target)) continue
    const from = siblings(node)
    from.splice(from.indexOf(node), 1)
    if (placement === 'inside' && 'children' in node) {
      node.parentId = 'children' in target ? target.id : null
      node.sectionId = 'documents' in target ? target.id : null
      if ('children' in target) target.children.push(node)
      else target.documents.push(node)
    } else {
      if ('children' in node) {
        node.parentId = 'children' in target ? target.parentId : null
        node.sectionId = 'children' in target ? target.sectionId : null
      }
      const to = siblings(target)
      to.splice(to.indexOf(target) + Number(placement === 'after'), 0, node)
    }
  }
  return roots
}
