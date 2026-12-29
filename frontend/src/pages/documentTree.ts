import type { Article, Book, BookSection, Category, DocumentNode, DocumentPlacement, DocumentSummary, Library, Permission } from '../api/wiki'

// 分享菜单只有标题和层级，手册目录还带编辑所需的完整文档信息。
export type Chapter<T> = { id: number; title: string; children: T[] }
export type SectionNode<T = DocumentNode> = BookSection & { documents: T[] }
export type OutlineItem<T = DocumentNode> = T | SectionNode<T>
type ItemType = 'section' | 'document'
type Positioned = Pick<DocumentSummary, 'position' | 'id'>
export type Move = {
  id: number; sourceType?: ItemType
  targetId: number; targetType?: ItemType
  placement: DocumentPlacement
}

export type Placement = { book?: Book; category?: Category; access?: Permission; password?: string }

// 手册和分类的编号可能相同。仅显式选中 0 才能移至未分类，失效的选项不可提交。
export function resolvePlacement(node: DocumentSummary, catalog: Pick<Library, 'books' | 'categories'> | undefined,
  value: string, inherited: boolean, access: Permission = 'hidden'): Placement | undefined {
  if (!catalog || (!node.bookId && value === String(node.categoryId || 0))) return
  const book = catalog.books.find(item => 'book-' + item.id === value)
  const category = catalog.categories.find(item => String(item.id) === value)
  if (book ? book.id === node.bookId : !category && value !== '0') return
  return { book, category, access: inherited && node.visible ? access : undefined }
}

// 分组和文档可以同号，折叠、React 和拖拽共用同一标识。
export function itemKey(node: { id: number }) {
  return 'documents' in node ? `section-${node.id}` : node.id
}
export type ItemKey = ReturnType<typeof itemKey>

// 只展开通往所选文档的上级，保留文档自身和其他分支的折叠状态。
export function ancestorKeys<T extends Chapter<T>>(nodes: OutlineItem<T>[], id?: number): ItemKey[] | undefined {
  if (id === undefined) return
  for (const node of nodes) {
    const section = 'documents' in node
    if (!section && node.id === id) return []
    const path = ancestorKeys(section ? node.documents : node.children, id)
    if (path) return [itemKey(node), ...path]
  }
}

export function normalizeSlug(value: string) {
  return value.trim().normalize('NFC').toLowerCase().normalize('NFC')
}

export function findChapter(documents: DocumentSummary[], key?: string) {
  if (!key) return documents[0]
  const slug = normalizeSlug(key)
  return documents.find(d => String(d.id) === slug || d.slug === slug)
}

// 移动、权限和 Slug 只更新目录。单篇和整本导出都从草稿取标题和正文。
export function articleForExport(current?: DocumentSummary, draft?: Article, author = false) {
  return current && draft ? { ...current, title: draft.title, content: draft.content, blocks: author ? draft.blocks : undefined } : draft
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
