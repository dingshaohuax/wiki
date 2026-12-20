import type { Category, Library } from '../api/wiki'

export type CatalogGroup = {
  category?: Category
  books: Library['books']
  standalone: Library['standalone']
}

// 0 只是前端的未分类分组，不对应分类记录，也不计入分类数量。
export function catalogGroups(
  { categories, books, standalone }: Pick<Library, 'categories' | 'books' | 'standalone'>,
  query: string, kind: string, mine: boolean,
) {
  const groups = new Map<number, CatalogGroup>()
  for (const category of categories) groups.set(category.id, { category, books: [], standalone: [] })
  groups.set(0, { books: [], standalone: [] })
  if (kind !== 'document') {
    for (const b of books) {
      if (!query || (b.title + '\n' + b.description).toLowerCase().includes(query)) groups.get(b.categoryId)?.books.push(b)
    }
  }
  if (kind !== 'book') {
    for (const d of standalone) {
      if (!query || d.title.toLowerCase().includes(query)) groups.get(d.categoryId ?? 0)?.standalone.push(d)
    }
  }
  return Array.from(groups.values()).filter(g => g.books.length || g.standalone.length || (g.category && mine && !query && !kind))
}
