// 兼容旧首页的分类、列表和搜索书签。普通访问不再加载全站知识库。
export function legacyLibraryURL(search: string) {
  const params = new URLSearchParams(search)
  const category = Number(params.get('category'))
  const books = params.has('category') || params.get('view') === 'books'
  if (!books && !params.has('view') && !params.get('q')?.trim()) return
  const pathname = category > 0 && Number.isSafeInteger(category) ? `/category/${category}` : books ? '/books' : '/recent'
  params.delete('category')
  params.delete('view')
  return { pathname, search: params.toString() }
}

export function guestbookURL(username?: string) {
  return username ? '/guestbook/' + encodeURIComponent(username) : '/guestbook'
}

export function bookURL(username: string, path: string) {
  return '/' + encodeURIComponent(username) + '/' + encodeURIComponent(path)
}

export function documentURL(username: string, path: string, key: string | number) {
  return bookURL(username, path) + '/' + encodeURIComponent(key)
}
