import { GFM, parser } from '@lezer/markdown'

const markdownParser = parser.configure(GFM)
// 单独一行的 <img> 等标签会被归入 HTMLBlock，展开后才能定位每个标签。
const blockParser = markdownParser.configure({ remove: ['HTMLBlock'] })

export type DocumentImage = { from: number; to: number; source: string }

export function documentImageSource(src: string, documentId: number, origin: string): string | null {
  if (!src?.includes('/api/assets/doc-') || !/^(?:\/|https?:\/\/)/i.test(src) || /[\\\p{Cc}]/u.test(src)) return null
  try {
    const url = new URL(src, origin)
    if (url.origin !== origin || url.username || url.password) return null
    const match = /^\/api\/assets\/doc-([1-9]\d*)\/([\w.~%-]+)$/.exec(url.pathname)
    if (!match || match[1] === String(documentId) || /[/\\\p{Cc}]/u.test(decodeURIComponent(match[2]))) return null
    return url.pathname
  } catch {
    return null
  }
}

// 只记录图片地址的范围，保留标题、宽度、URL 后缀和原有换行。命名引用可能和普通链接共用定义。
export function findDocumentImages(markdown: string, documentId: number, origin: string): DocumentImage[] {
  const images: DocumentImage[] = []
  if (!markdown.includes('/api/assets/doc-')) return images

  function add(from: number, to: number) {
    const src = markdown.slice(from, to)
    const source = documentImageSource(src, documentId, origin)
    if (!source) return
    const suffix = src.search(/[?#]/)
    images.push({ from, to: suffix < 0 ? to : from + suffix, source })
  }

  let literal = ''
  function readTag(tag: string, from: number) {
    const raw = /^<(\/?)(code|pre|script|style|textarea)[\s>]/i.exec(tag)
    if (raw) {
      const name = raw[2].toLowerCase()
      if (!literal && !raw[1]) literal = name
      else if (literal === name && raw[1]) literal = ''
    }
    if (literal || !/^<img\s/i.test(tag)) return
    // 按属性逐个读取，避免误匹配 data-src 或 alt、title 中的 src 示例。
    for (const attr of tag.matchAll(/\s([\w:.-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)/g)) {
      if (attr[1].toLowerCase() !== 'src') continue
      const quote = /^['"]/.test(attr[2]) ? 1 : 0
      const end = from + attr.index + attr[0].length
      add(end - attr[2].length + quote, end - quote)
      break
    }
  }

  function scan(text: string, offset: number, syntax: typeof markdownParser) {
    syntax.parse(text).iterate({
      enter(node) {
        if (node.name === 'HTMLBlock') {
          scan(text.slice(node.from, node.to), offset + node.from, blockParser)
        } else if (node.name === 'HTMLTag') {
          readTag(text.slice(node.from, node.to), offset + node.from)
        } else if (node.name === 'Image') {
          const url = node.node.getChild('URL')
          if (url && !literal) {
            const angle = text[url.from] === '<' ? 1 : 0
            add(offset + url.from + angle, offset + url.to - angle)
          }
          return false // 不把替代文本里的标记当成其他图片。
        }
      }
    })
  }

  scan(markdown, 0, markdownParser)
  return images
}

export function replaceDocumentImages(markdown: string, images: readonly DocumentImage[], urls: ReadonlyMap<string, string>) {
  let result = '', start = 0
  for (const { from, to, source } of images) {
    const url = urls.get(source)
    if (!url) continue
    result += markdown.slice(start, from) + url
    start = to
  }
  return result + markdown.slice(start)
}
