import type { Profile } from '../api/wiki.ts'

// 只用于横幅展示。目录、统计和作者权限由当前会话的接口结果决定。
export type ProfilePreview = Pick<Profile, 'username' | 'nickname' | 'bio' | 'avatar' | 'banner'>
const key = 'wiki:profile-previews'
const limit = 3

function valid(data: ProfilePreview) {
  return data && typeof data.username === 'string' && typeof data.nickname === 'string' && !!data.nickname.trim() &&
    typeof data.bio === 'string' && typeof data.avatar === 'string' && typeof data.banner === 'string' &&
    (!data.avatar || /^(https?:\/\/|\/api\/assets\/profile-avatar\/)/i.test(data.avatar)) &&
    (!data.banner || /^(https?:\/\/|\/api\/assets\/profile-banner\/)/i.test(data.banner))
}

function savedProfiles(): ProfilePreview[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(list)) return list.filter(valid).slice(0, limit)
  } catch { /* 存储不可用或缓存已损坏 */ }
  return []
}

export function readProfilePreview(username: string): ProfilePreview | undefined {
  if (!username) return
  // 直达作者页时，服务端已经查到了最新的公开资料。
  const embedded = typeof document !== 'undefined' && document.getElementById('profile-data')?.textContent
  if (embedded) {
    try {
      const data = JSON.parse(embedded)
      if (valid(data) && data.username === username) return data
    } catch { /* 回退到本地缓存 */ }
  }
  return savedProfiles().find(item => item.username === username)
}

export function syncProfilePreview(previousUsername: string, profile?: ProfilePreview) {
  if (!previousUsername) return
  // 第一次请求完成后丢弃首屏快照，避免站内返回时覆盖新资料。
  if (typeof document !== 'undefined') document.getElementById('profile-data')?.remove()
  const saved = savedProfiles()
  const next = saved.filter(item => item.username !== previousUsername && item.username !== profile?.username)
  if (profile && valid(profile)) {
    const { username, nickname, bio, avatar, banner } = profile
    const current = saved.find(item => item.username === username)
    if (previousUsername === username && current?.nickname === nickname && current.bio === bio &&
      current.avatar === avatar && current.banner === banner) return
    next.unshift({ username, nickname, bio, avatar, banner })
  } else if (next.length === saved.length) return
  try {
    if (next.length) localStorage.setItem(key, JSON.stringify(next.slice(0, limit)))
    else localStorage.removeItem(key)
  } catch { /* 保存失败不影响正常显示 */ }
}
