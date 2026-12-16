import { documentLinks, linkSuffix } from './documentLinks.ts'

const prefix = '/api/assets/doc-'

function validFile(encoded: string) {
  try {
    const name = decodeURIComponent(encoded)
    return !!name.trim() && name !== '.' && name !== '..' && !/[/\\\p{Cc}]/u.test(name)
  } catch {
    return false
  }
}

// 只标记原文中要换址的部分。服务端去掉标记后核对原文，再按新文档 ID 生成地址。
export function duplicateContent(content: string, origin: string) {
  if (content.includes('\0')) throw new Error('正文含有空字符，无法创建副本。')
  const assets = new Set<string>()
  const external = new Set<string>()
  let result = '', offset = 0
  for (const { start, end, url, kind, referencedAsset, autolink } of documentLinks(content, { forDuplicate: true })) {
    let local: URL | undefined
    if (/^(?:\/|https?:\/\/)/i.test(url)) {
      try {
        const link = new URL(url, origin)
        if (link.origin === origin) local = link
      } catch { /* 无法解析的外链原样保留 */ }
    }
    // 同时检查解析前的路径，防止 URL 将文件名中的 .. 等路径段消去。
    const path = url.split(/[?#]/, 1)[0].replace(/^(?:https?:)?\/\/[^/]+/i, '')
    if (!local || !(path.startsWith(prefix) || local.pathname.startsWith(prefix))) {
      if ((kind || referencedAsset || local?.pathname.startsWith('/api/assets/')) && !/^data:/i.test(url)) {
        external.add(url.split('#', 1)[0])
      }
      continue
    }

    const match = /^\/api\/assets\/doc-([1-9]\d{0,18})\/([\w.~%-]+)(\/download)?$/.exec(path)
    if (!match || local.username || local.password || local.pathname !== path
      || BigInt(match[1]) > 9223372036854775807n || !validFile(match[2])) {
      throw new Error('正文中有无效的站内文档资源地址，请修正后再创建副本。')
    }
    const raw = content.slice(start, end)
    const address = raw.slice(0, raw.length - linkSuffix(raw).length).trimEnd()
    // 自动链接必须保留协议和主机，换成相对路径后 Markdown 无法再识别。
    const from = autolink ? start + raw.indexOf(prefix) : end - raw.trimStart().length
    const to = start + (match[3] ? address.replace(/\\?\/download$/, '') : address).length
    assets.add(prefix + match[1] + '/' + match[2])
    result += content.slice(offset, from) + '\0' + content.slice(from, to) + '\0'
    offset = to
  }
  return { content: result + content.slice(offset), assetCount: assets.size, externalCount: external.size }
}
