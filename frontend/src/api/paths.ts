import type { GetScrollRestorationKeyFunction } from 'react-router'

// 路由在离开前保存当前位置。共用一个位置，切换栏目时就会沿用点击时的高度。
export const scrollKey: GetScrollRestorationKeyFunction = (location, matches) => {
  const route = matches.at(-1)
  if (route?.handle !== 'library') return location.key
  if (route.params.categoryId || new URLSearchParams(location.search).has('category')) {
    return location.pathname + location.search
  }
  return 'library:' + (route.params.username ?? '')
}

export function guestbookURL(owner?: string | number) {
  return owner ? '/guestbook/' + encodeURIComponent(owner) : '/guestbook'
}

export function bookURL(username: string, path: string) {
  return '/' + encodeURIComponent(username) + '/' + encodeURIComponent(path)
}

export function documentURL(username: string, path: string, key: string | number) {
  return bookURL(username, path) + '/' + encodeURIComponent(key)
}
