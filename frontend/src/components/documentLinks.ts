import { GFM, parser } from '@lezer/markdown'

// 普通 HTML 块要展开成单个标签才能定位媒体地址。保留跨段注释，避免误上传注释中的附件。
const markdown = parser.configure([GFM, { parseBlock: [{
  name: 'HTMLBlock',
  parse(cx, line) {
    if (!line.text.startsWith('<!--', line.pos)) return false
    const start = cx.lineStart + line.pos
    while (!line.text.includes('-->') && cx.nextLine()) {}
    cx.nextLine()
    cx.addElement(cx.elt('CommentBlock', start, cx.prevLineEnd()))
    return true
  },
}] }])
const entities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['colon', ':'], ['Tab', '\t'], ['NewLine', '\n'],
  ['num', '#'], ['quest', '?'],
])
const entity = /&(?:#(?:\d{1,7}|[xX][\da-fA-F]{1,6})|[a-zA-Z]+);/g
const escapes = new RegExp(/\\[!-/:-@\[-`{-~]/.source + '|' + entity.source, 'g')
const separators = new RegExp(entity.source + '|' + /\\?[?#]/.source, 'g')

function unescapeToken(token: string) {
  if (token[0] === '\\') return token[1]
  if (token[0] !== '&') return token
  if (token[1] !== '#') return entities.get(token.slice(1, -1)) ?? token
  const code = Number(token.slice(2, -1).replace(/^x/i, '0x'))
  return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\uFFFD'
}

// 编辑器序列化附件链接和媒体标签时会转义地址。保留 % 编码，由调用方按路径段解码。
function decode(text: string, html: boolean) {
  const url = text.replace(html ? entity : escapes, unescapeToken)
  return /\p{Cc}/u.test(url) ? '' : html ? url.trim() : url
}

// 保留后缀原有的转义方式，不能把文件名里 &#32; 等字符引用中的 # 当作锚点。
export function linkSuffix(raw: string) {
  for (const match of raw.matchAll(separators)) {
    const marker = unescapeToken(match[0])
    if (marker === '?' || marker === '#') return raw.slice(match.index)
  }
  return ''
}

export type AssetKind = 'image' | 'audio' | 'video' | 'attachment'
// 只有独立的资源地址有 kind。命名定义可能被普通链接共用，单独标明是否用作图片或附件。
type DocumentLink = {
  start: number; end: number; url: string; kind?: AssetKind
  referencedAsset?: boolean; autolink?: boolean
}

// 返回原文中可直接替换的地址范围，保留引号、尖括号、附件标题、格式和换行。
export function documentLinks(content: string, { forDuplicate = false } = {}): DocumentLink[] {
  const links: DocumentLink[] = []
  const definitions = new Map<string, DocumentLink>()
  const used = new Map<string, boolean>() // 是否有图片使用这条定义
  let literal = ''
  let media: 'audio' | 'video' | undefined

  function tagLinks(tag: string, offset: number) {
    const match = /^<(\/?)([\w-]+)(?=[\s/>])/.exec(tag)
    if (!match) return
    const name = match[2].toLowerCase()
    if (literal) {
      if (match[1] && name === literal) literal = ''
      return
    }
    if (match[1]) {
      if (name === media) media = undefined
      return
    }
    if (/^(code|pre|script|style|textarea)$/.test(name)) literal = name
    if (!/^(a|img|audio|video|source|track|span|div)$/.test(name)) return
    const attrs = new Map<string, { start: number; end: number; value: string }>()
    // 逐个读取属性，包括无值的卡片标志，排除 data-src、title 内的示例以及重复的属性。
    for (const attr of tag.matchAll(/\s([\w:.-]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g)) {
      const key = attr[1].toLowerCase()
      if (attrs.has(key)) continue
      const value = attr[2] ?? ''
      const quote = /^['"]/.test(value) ? 1 : 0
      const after = offset + attr.index + attr[0].length
      const start = after - value.length + quote, end = after - quote
      attrs.set(key, { start, end, value: content.slice(start, end) })
    }
    function add(key: string, kind?: AssetKind) {
      const attr = attrs.get(key)
      if (!attr) return
      const url = decode(attr.value, true)
      if (url) links.push({ start: attr.start, end: attr.end, url, kind })
    }
    if (name === 'audio' || name === 'video') {
      if (!tag.endsWith('/>')) media = name
      add('src', name)
      if (name === 'video') add('poster', 'image')
    } else if (name === 'img') add('src', 'image')
    else if (name === 'source') add('src', media)
    else if (name === 'track') add('src', media ? 'attachment' : undefined)
    else if (name === 'a') add('href')
    else if (attrs.has('data-upload-file-card') && attrs.get('data-name')?.value) {
      add('data-url', 'attachment')
    }
    const srcset = forDuplicate && (name === 'img' || name === 'source') && attrs.get('srcset')
    if (srcset) {
      // 只取每项开头的 URL，保留宽度、像素密度及 data: 地址中的逗号。
      for (const item of srcset.value.matchAll(/(?:^|,)\s*(\S+?)(?=\s|,(?:\s|$)|$)/g)) {
        const url = decode(item[1], true)
        const end = srcset.start + item.index + item[0].length
        if (url) links.push({ start: end - item[1].length, end, url, kind: 'image' })
      }
    }
  }

  function label(text: string) {
    return text.trim().replace(/\s+/g, ' ').toLowerCase()
  }

  markdown.parse(content).iterate({
    enter(node) {
      if (node.name === 'HTMLTag') {
        tagLinks(content.slice(node.from, node.to), node.from)
      } else if (forDuplicate && !literal && node.name === 'URL') {
        // 尖括号自动链接和 GFM 裸链都有 URL 节点。显式链接的地址由父节点处理。
        for (let parent = node.node.parent; parent; parent = parent.parent) {
          if (parent.name === 'Link' || parent.name === 'Image' || parent.name === 'LinkReference') return
        }
        const url = content.slice(node.from, node.to)
        if (/^https?:\/\//i.test(url)) links.push({ start: node.from, end: node.to, url, autolink: true })
      } else if (!literal && (node.name === 'Link' || node.name === 'Image' || node.name === 'LinkReference')) {
        // [网址](目标) 的标题本身也可能被识别成 URL。
        const dest = forDuplicate && node.name === 'Link'
          ? node.node.getChildren('URL').find(child => child.prevSibling && content[child.prevSibling.from] === '(')
          : node.node.getChild('URL')
        const ref = node.node.getChild('LinkLabel')
        const key = ref && label(content.slice(ref.from + 1, ref.to - 1))
        if (dest) {
          const angle = content[dest.from] === '<' ? 1 : 0
          const start = dest.from + angle, end = dest.to - angle
          const link: DocumentLink = { start, end, url: decode(content.slice(start, end), false) }
          const title = node.node.getChild('LinkTitle')
          const attachment = title && content.slice(title.from + 1, title.to - 1) === 'attachment'
          if (node.name === 'LinkReference') {
            if (attachment) link.referencedAsset = true
            if (key && !definitions.has(key)) definitions.set(key, link)
          } else if (link.url) {
            if (node.name === 'Image') link.kind = 'image'
            else if (attachment && !content.startsWith('[]', node.from)) link.kind = 'attachment'
            links.push(link)
          }
        } else if (node.name !== 'LinkReference' && content[node.to - 1] === ']') {
          // [标题][标识]、[标识][]、[标识] 共用第一条同名定义。
          const from = node.from + (node.name === 'Image' ? 2 : 1)
          const name = key || label(content.slice(from, (ref?.from ?? node.to) - 1))
          used.set(name, node.name === 'Image' || !!used.get(name))
        }
        if (node.name === 'Image') return false // 替代文本里的标记不再单独渲染。
      }
    },
  })
  for (const [key, link] of definitions) if (used.has(key) && link.url) {
    if (used.get(key)) link.referencedAsset = true
    links.push(link)
  }
  // 链接中可能嵌有图片，语法树的访问顺序与地址在原文中的顺序不同。
  return links.sort((a, b) => a.start - b.start)
}

// 单个资源换址时，按同一 URL 在编辑器中出现的次序定位，保留原文的注释和 HTML 属性。
// 多个引用共享一个定义等无法一一对应的情形，由调用方使用实际编辑结果。
export function replaceAssetLink(raw: string, before: string, after: string) {
  const prev = documentLinks(before)
  const next = documentLinks(after)
  if (prev.length !== next.length) return
  const index = prev.findIndex((link, i) => link.url !== next[i].url)
  if (index < 0 || prev.some((link, i) => i !== index && link.url !== next[i].url)) return
  const matches = (link: DocumentLink) => link.url === prev[index].url
  const original = documentLinks(raw).filter(matches)
  if (original.length !== prev.filter(matches).length) return
  const { start, end } = original[prev.slice(0, index).filter(matches).length]
  const replacement = after.slice(next[index].start, next[index].end)
  return raw.slice(0, start) + replacement + raw.slice(end)
}
