export function guestbookURL(owner?: string | number) {
  return owner ? '/guestbook/' + encodeURIComponent(owner) : '/guestbook'
}

export function bookURL(username: string, path: string) {
  return '/' + encodeURIComponent(username) + '/' + encodeURIComponent(path)
}

export function documentURL(username: string, path: string, key: string | number) {
  return bookURL(username, path) + '/' + encodeURIComponent(key)
}
