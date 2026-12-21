import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { bookEndpoint, permissionOf, request, type Article, type Book, type DocumentSummary } from '../api/wiki.ts'
import { bookURL } from '../api/paths.ts'
import { chapterPath, normalizeSlug } from '../pages/documentTree.ts'
import { chapterComment, markdownAttachment } from './zipMetadata.ts'
import { documentLinks, linkSuffix } from './documentLinks.ts'

const MiB = 1024 * 1024
const objectName = /^[\w-]{22}_\d{8}-\d{6}_(.+)$/
const directoryChanged = '手册目录已变更，请保存草稿并刷新后重新导出。'

export type ExportOptions = { book?: Book; chapters?: DocumentSummary[]; restricted: boolean }
type Progress = (message: string) => void

export async function readExportArticles(draft: Article, { book, chapters, restricted }: ExportOptions,
  onProgress: Progress, signal: AbortSignal) {
  const list = chapters ?? [draft]
  if (list.length > 1000) throw new Error('一次最多导出 1,000 篇文档。')
  const articles: Article[] = []
  const encoder = new TextEncoder()
  let size = 0
  for (const item of list) {
    signal.throwIfAborted()
    if (chapters) onProgress(`正在读取文档 ${articles.length + 1}/${list.length}…`)
    const doc = item.id === draft.id ? draft : await request<Article>(`/api/documents/${item.id}`, 'GET', undefined, signal)
    if (doc.bookId !== item.bookId || doc.parentId !== item.parentId) throw new Error(directoryChanged)
    size += encoder.encode(doc.content).length
    if (size > 20 * MiB) throw new Error('正文合计超过 20 MiB，请分批导出。')
    articles.push({ ...doc, visible: doc.visible && permissionOf(item) === 'public' })
  }
  if (!chapters && restricted) articles[0].visible = false
  // 当前章用的是本地草稿。读完正文再核对一次目录，保留旧窗口和最新目录中较严的限制。
  if (book) {
    const manual = await request<{ book: Book; documents: DocumentSummary[] }>(
      bookEndpoint(book.username, book.path), 'GET', undefined, signal)
    if (manual.book.id !== book.id) throw new Error(directoryChanged)
    const latest = new Map(manual.documents.map(d => [d.id, d]))
    const bookRestricted = permissionOf(book) !== 'public' || permissionOf(manual.book) !== 'public'
    for (const doc of articles) {
      const current = latest.get(doc.id)
      if (!current || current.bookId !== doc.bookId || current.parentId !== doc.parentId) throw new Error(directoryChanged)
      // 整本导入会恢复层级，单篇导入还要带上全部上级的限制。
      const path = chapters ? [current] : chapterPath(manual.documents, current)
      const restrictedByBook = bookRestricted && (!chapters || !doc.parentId)
      if (restrictedByBook || path.some(d => permissionOf(d) !== 'public')) doc.visible = false
    }
  }
  return articles
}

function fileName(name: string) {
  const safe = name.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim().replace(/[ .]+$/, '')
  if (/^(?:\._|__MACOSX$|(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))/i.test(safe)) return '_' + safe
  return safe || '未命名文档'
}

// 老地址用 Base64URL 编码整个对象名。以还原后的完整对象名去重，以原文件名保存。
function assetObject(ref: string) {
  const name = decodeURIComponent(ref)
  if (/[/\\\p{Cc}]/u.test(name)) throw new Error('无效的附件路径。')
  if (objectName.test(name) || !/^[\w-]+$/.test(name)) return name
  const binary = atob(name.replaceAll('-', '+').replaceAll('_', '/'))
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)))
}

function relativeLink(from: string, to: string) {
  const folder = from.split('/').slice(0, -1)
  const parts = to.split('/')
  let common = 0
  while (common < folder.length && folder[common] === parts[common]) common++
  // 括号、单引号等在 Markdown 及 HTML 属性中都有特殊含义。
  return '../'.repeat(folder.length - common) + parts.slice(common).map(part =>
    encodeURIComponent(part).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  ).join('/')
}

function localLink(raw: string, origin: string) {
  if (!/^(?:\/|https?:\/\/)/i.test(raw) || /[\\\p{Cc}]/u.test(raw)) return
  try {
    const url = new URL(raw, origin)
    if (url.origin === origin && !url.username && !url.password) return url
  } catch { /* 非法链接保留原文 */ }
}

async function download(path: string, name: string, signal: AbortSignal) {
  try {
    const res = await fetch(path + '/download', { signal, cache: 'no-store', redirect: 'error', mode: 'same-origin' })
    if (res.status !== 200 || res.headers.get('Content-Type')?.split(';')[0] !== 'application/octet-stream') {
      throw new Error('附件响应无效')
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (!bytes.length || bytes.length > 10_000_000) throw new Error('附件大小无效')
    return bytes
  } catch (cause) {
    signal.throwIfAborted()
    throw new Error(`无法下载附件「${name}」，请检查文件和访问权限后重试。`, { cause })
  }
}

// 目录先序，先为所有章节分配路径，正文可以链接后面的章节。
function chapterPaths(articles: Article[], book?: Book) {
  const paths = new Map<number, string>()
  const routes = new Map<string, string>()
  const publicSources = new Map<number, Set<string>>()
  const url = book && bookURL(book.username, book.path)
  for (const doc of articles) {
    const { id, parentId, title, slug } = doc
    // 访客只能读取公开来源正文中仍有引用的附件，父章节的限制也会继承。
    if (articles.length > 1 && permissionOf(doc) === 'public' && (!parentId || publicSources.has(parentId))) {
      publicSources.set(id, new Set(doc.content.match(/\/api\/assets\/doc-\d+\/[\w.~%-]+/g)))
    }
    const parent = parentId && paths.get(parentId)
    const base = fileName(title) + (articles.length > 1 ? '-' + id : '')
    const path = (parent ? parent.slice(0, -3) + '/' : '') + base + '.md'
    if (path.length > 4096 || path.split('/').length > 64) throw new Error(`「${title}」的目录过深或路径过长。`)
    paths.set(id, path)
    routes.set('/article/' + id, path)
    if (url) {
      routes.set(`${url}/${id}`, path)
      if (slug) routes.set(`${url}/${normalizeSlug(slug)}`, path)
    }
  }
  return { paths, routes, publicSources }
}

export async function exportDocuments(articles: Article[], origin: string, onProgress: Progress,
  signal: AbortSignal, book?: Book): Promise<Blob> {
  signal.throwIfAborted()
  if (!articles.length || articles.length > 1000) throw new Error('一次可导出 1 至 1,000 篇文档。')
  const { paths, routes, publicSources } = chapterPaths(articles, book)

  // 二进制附件不再压缩，直接将各段交给 Blob，避免生成整包的临时副本。
  const chunks: BlobPart[] = []
  let size = 0, total = 0
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    size += chunk.byteLength
    if (size > 256 * MiB) throw new Error('ZIP 超过 256 MiB，请分批导出。')
    chunks.push(chunk)
  })
  const objects = new Map<string, string>()
  const downloads = new Map<string, string>()
  let lastYield = performance.now()
  for (const [i, { id, title, content, visible, passwordProtected }] of articles.entries()) {
    if (performance.now() - lastYield > 50) {
      onProgress(`正在打包文档 ${i + 1}/${articles.length}…`)
      await new Promise(resolve => setTimeout(resolve, 0))
      lastYield = performance.now()
    }
    signal.throwIfAborted()
    const path = paths.get(id)!
    let hidden = visible === false || !!passwordProtected
    let markdown = '', offset = 0
    for (const { start, end, url } of documentLinks(content)) {
      const link = localLink(url, origin)
      if (!link) continue
      const asset = /^(\/api\/assets\/doc-([1-9]\d*)\/([\w.~%-]+))(?:\/download)?$/.exec(link.pathname)
      let target: string | undefined
      if (asset) {
        const [, source, docId, ref] = asset
        const sourceId = Number(docId)
        // 重导时附件将绑定到引用它的章节。无法确认原件公开时，整章按隐藏导入。
        if (sourceId !== id && !publicSources.get(sourceId)?.has(source)) hidden = true
        let key: string
        try { key = assetObject(ref) } catch { throw new Error(`「${title}」中的附件地址无效。`) }
        target = objects.get(key)
        if (!target) {
          const name = fileName(key.replace(objectName, '$1'))
          target = `assets/${objects.size + 1}/${name}`
          objects.set(key, target)
        }
        downloads.set(source, target)
        if (objects.size + articles.length > 4096) throw new Error('文档和附件合计超过 4,096 项，请分批导出。')
      } else {
        try { target = routes.get(normalizeSlug(decodeURIComponent(link.pathname))) } catch { continue }
      }
      if (!target) continue
      const suffix = linkSuffix(content.slice(start, end))
      markdown += content.slice(offset, start) + relativeLink(path, target) + suffix
      if (markdown.length > 4_000_000) throw new Error(`「${title}」的正文超过 200 万字。`)
      offset = end
    }
    markdown += content.slice(offset)
    if (markdown.length > 2_000_000) {
      let length = 0
      for (const _ of markdown) if (++length > 2_000_000) throw new Error(`「${title}」的正文超过 200 万字。`)
    }
    const bytes = strToU8(markdown)
    total += strToU8(title).length + bytes.length
    if (total > 20 * MiB) throw new Error('标题和正文合计超过 20 MiB，请分批导出。')
    const entry = new ZipDeflate(path)
    entry.comment = chapterComment(title, hidden)
    zip.add(entry)
    entry.push(bytes, true)
  }

  // 不同文档可能引用同一对象，每个来源分别鉴权，压缩包中只保留一份。
  const saved = new Set<string>()
  let index = 0
  for (const [source, path] of downloads) {
    signal.throwIfAborted()
    onProgress(`正在下载附件 ${++index}/${downloads.size}…`)
    const bytes = await download(source, path.split('/').at(-1)!, signal)
    if (saved.has(path)) continue
    const entry = new ZipPassThrough(path)
    if (/\.(?:md|markdown)$/i.test(path)) entry.comment = markdownAttachment
    if (/\.webp$/i.test(path)) {
      const key = assetObject(source.split('/').at(-1)!)
      if (objectName.test(key)) entry.comment = 'wiki-v1:webp:' + key.slice(0, 22)
    }
    zip.add(entry)
    entry.push(bytes, true)
    saved.add(path)
  }
  signal.throwIfAborted()
  zip.end()
  return new Blob(chunks, { type: 'application/zip' })
}
