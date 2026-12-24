import type { Session } from './wiki.ts'

// 只缓存展示信息，菜单和写入操作始终等待真实会话。
type HomeAction = 'member' | 'guest' | 'hidden'
const key = 'wiki:home-action'
const avatarKey = 'wiki:account-avatar'
const usernameKey = 'wiki:account-username'

export function readHomeAction(): HomeAction {
  if (typeof window === 'undefined') return 'guest'
  try {
    const action = window.localStorage.getItem(key)
    if (action === 'member' || action === 'hidden') return action
  } catch { /* 本地存储不可用 */ }
  return 'guest'
}

export function readAccountAvatar() {
  try {
    const url = window.localStorage.getItem(avatarKey)
    if (url && /^(https?:\/\/|\/api\/assets\/profile-avatar\/)/i.test(url)) return url
  } catch { /* 本地存储不可用 */ }
}

export function previewOwnProfile(username: string) {
  try {
    return !!username && readHomeAction() === 'member' && window.localStorage.getItem(usernameKey) === username
  } catch { return false }
}

// 登录、退出和初始化时还没有新资料，先清除上一个账号的信息。
export function rememberHomeAction(action: HomeAction, member?: Pick<Session, 'avatar' | 'username'>) {
  try {
    const storage = window.localStorage
    function update(field: string, value?: string) {
      const previous = storage.getItem(field)
      if (value && value !== previous) storage.setItem(field, value)
      else if (!value && previous) storage.removeItem(field)
    }
    update(usernameKey, member?.username)
    update(avatarKey, member?.avatar)
    update(key, action)
  } catch { /* 不影响登录和退出 */ }
}

export function syncHomeAction(session: Session) {
  if (session.userId) rememberHomeAction('member', session)
  else rememberHomeAction(session.loginEnabled ? 'guest' : 'hidden')
}
