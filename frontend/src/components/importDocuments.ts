import { unzipSync, type UnzipFileFilter, type Unzipped } from 'fflate'
import { uploadFile } from '../api/upload.ts'
import { chapterMetadata, checkData, markdownAttachment, zipMetadata } from './zipMetadata.ts'
import { documentLinks, linkSuffix } from './documentLinks.ts'

type Imported = { title: string; content: string; parentIndex: number | null; hidden?: boolean }
type Chapter = { name: string; bodies: string[]; children: Map<string, Chapter> }
type Entry = { name: string; size: number; crc: number; comment: string }
type Progress = (message: string) => void

const markdown = /\.(?:md|markdown)$/i
const numbered = /-[1-9]\d*$/
const MiB = 1024 * 1024
const maxContent = 2_000_000
const maxBytes = maxContent * 4 + 3 // UTF-8 最多四字节，另留文件头 BOM。
const decoder = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()

function checkLength(text: string, name: string) {
  if (text.length > maxContent) {
    let length = 0
    for (const _ of text) if (++length > maxContent) throw new Error(`「${name}」的正文超过 200 万字。`)
  }
}

function decode(bytes: Uint8Array, name: string) {
  let text: string
  try {
    text = decoder.decode(bytes)
  } catch {
    throw new Error(`「${name}」需要是 UTF-8 编码的 Markdown 文本。`)
  }
  if (text.includes('\0')) throw new Error(`「${name}」包含无效的空字符。`)
  checkLength(text, name)
  return text
}

function validate(docs: Imported[]) {
  let total = 0, payload = 0
  for (const doc of docs) {
    const { title, content } = doc
    if ([...title].length > 180) throw new Error('文档标题不能超过 180 个字符。')
    checkLength(content, title)
    total += encoder.encode(title).length + encoder.encode(content).length
    payload += encoder.encode(JSON.stringify(doc)).length + 1
    if (total > 20 * MiB) throw new Error('一次导入的标题和正文合计不能超过 20 MiB。')
    if (payload + 1024 > 32 * MiB) throw new Error('导入请求超过 32 MiB，请拆分后重试。')
  }
}

function extract(bytes: Uint8Array, filter: UnzipFileFilter) {
  try {
    return unzipSync(bytes, { filter })
  } catch (error) {
    if (error instanceof Error && !('code' in error)) throw error
    throw new Error('无法解压 ZIP，请检查文件是否完整。')
  }
}

function fileData(files: Unzipped, { name, size, crc }: Entry) {
  if (!Object.hasOwn(files, name) || files[name].length !== size) throw new Error(`「${name}」的文件数据不完整。`)
  checkData(name, files[name], crc)
  return files[name]
}

// 第一遍只解压 Markdown，保留其他文件的索引，避免把未引用的附件读入内存。
function indexZip(bytes: Uint8Array, filename: string) {
  const metadata = zipMetadata(bytes)
  const entries = new Map<string, Entry>()
  const assets = new Map<string, Entry>()
  let count = 0, total = 0
  const files = extract(bytes, ({ name, size, originalSize, compression }) => {
    if (++count > 4096) throw new Error('ZIP 内文件数不能超过 4,096 个。')
    const entry = { name, size: originalSize, ...metadata() }
    const path = name.replaceAll('\\', '/').normalize('NFC')
    const parts = path.split('/').filter(part => part && part !== '.')
    if (/^(?:\/|[a-z]:)/i.test(path) || /[\x00-\x1f\x7f]/.test(path) || parts.includes('..')
      || path.length > 4096 || parts.length > 64) throw new Error('ZIP 包含无效的文件路径。')
    if (!parts.length || path.endsWith('/') || parts.some(part => part === '__MACOSX' || part.startsWith('._'))) return false
    const key = parts.join('/')
    if (entries.has(key) || assets.has(key)) throw new Error(`ZIP 包含重复路径「${key}」。`)
    if (!Number.isSafeInteger(size) || size < 0 || size > bytes.length || !Number.isSafeInteger(originalSize)
      || originalSize < 0 || (compression === 0 && size !== originalSize)) throw new Error('ZIP 文件数据不完整。')
    if (!markdown.test(key) || entry.comment === markdownAttachment) {
      assets.set(key, entry)
      return false
    }
    if (entries.size >= 1000) throw new Error('一次最多导入 1,000 篇文档。')
    if (originalSize > maxBytes) throw new Error(`「${key}」的正文超过 200 万字。`)
    total += originalSize
    if (total > 20 * MiB + 3 * (entries.size + 1)) throw new Error('一次导入的文档总大小不能超过 20 MiB。')
    entries.set(key, entry)
    return true
  })
  if (!entries.size) throw new Error('ZIP 中没有 Markdown 文件。')

  const roots = new Map<string, Chapter>()
  let allNumbered = true
  for (const path of entries.keys()) {
    let children = roots
    const parts = path.replace(markdown, '').split('/')
    for (const [index, part] of parts.entries()) {
      allNumbered &&= numbered.test(part)
      const node: Chapter = children.get(part) ?? { name: part, bodies: [], children: new Map() }
      children.set(part, node)
      children = node.children
      if (index === parts.length - 1) node.bodies.push(path)
    }
  }

  const archive = filename.replace(/(?: \(\d+\))?\.zip$/i, '').normalize('NFC')
  const exported = allNumbered && (archive === '全部章节' ||
    [...roots.values()].some(node => node.children.size && node.name.replace(numbered, '') === archive))
  const documents: Imported[] = []
  const sources = new Map<string, number>()
  function append(node: Chapter, parentIndex: number | null) {
    const title = (exported ? node.name.replace(numbered, '') : node.name).trim() || '未命名文档'
    const children = [...node.children.values()]
    // 目录有同名文档时优先使用，否则将 index 或 README 作为目录正文。
    const leaf = (name: string) => children.find(c => c.name.toLowerCase() === name && c.bodies.length === 1 && !c.children.size)
    const heading = node.bodies.length ? undefined : leaf('index') ?? leaf('readme')
    const index = documents.length
    for (const path of node.bodies.length ? node.bodies : heading?.bodies ?? ['']) {
      if (documents.length >= 1000) throw new Error('包含目录在内，一次最多导入 1,000 篇文档。')
      if (path) sources.set(path, documents.length)
      const entry = entries.get(path)
      const meta = entry && chapterMetadata(entry.comment)
      const content = entry ? decode(fileData(files, entry), path) : ''
      documents.push({ title: meta?.title ?? title, content, parentIndex, ...(meta?.hidden && { hidden: true }) })
    }
    for (const child of children) if (child !== heading) append(child, index)
  }
  for (const root of roots.values()) append(root, null)
  validate(documents)
  return { documents, sources, assets }
}

// 按 Markdown 原始所在目录解析，README 合并为目录正文也不会改变相对路径的基准。
function localPath(source: string, url: string) {
  if (!url || /^(?:[a-z][a-z\d+.-]*:|[\/\\?#])/i.test(url)) return
  const parts = source.split('/').slice(0, -1)
  const path = url.split(/[?#]/, 1)[0].replaceAll('\\', '/')
  for (const raw of path.split('/')) {
    let part = raw
    try { part = decodeURIComponent(raw) } catch { /* 文件名可以包含字面量 % */ }
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return ''
    } else {
      if (/[/\\\p{Cc}]/u.test(part)) return ''
      parts.push(part.normalize('NFC'))
    }
  }
  return parts.join('/')
}

const mediaTypes: Record<string, string> = {
  svg: 'image/svg+xml', webp: 'image/webp', gif: 'image/gif', png: 'image/png', avif: 'image/avif',
  bmp: 'image/bmp', jpg: 'image/jpeg', jpeg: 'image/jpeg', mp3: 'audio/mpeg', wav: 'audio/wav',
  m4a: 'audio/mp4', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  pdf: 'application/pdf',
}

async function uploadAssets(bytes: Uint8Array, needed: Map<string, Entry>, progress: Progress, signal: AbortSignal) {
  const uploaded = new Map<string, string>()
  if (!needed.size) return uploaded
  const names = new Set([...needed.values()].map(entry => entry.name))
  const files = extract(bytes, entry => names.has(entry.name))
  // 确认所有待上传文件都能完整解压后，再发出第一个上传请求。
  for (const entry of needed.values()) fileData(files, entry)
  for (const [path, entry] of needed) {
    signal.throwIfAborted()
    progress(`正在导入附件 ${uploaded.size + 1}/${needed.size}…`)
    const name = path.split('/').at(-1)!
    const ext = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()
    const type = ext && Object.hasOwn(mediaTypes, ext) ? mediaTypes[ext] : 'application/octet-stream'
    const asset = new File([files[entry.name]], name, { type })
    delete files[entry.name]
    try {
      const originalHash = type === 'image/webp' ? /^wiki-v1:webp:([\w-]{22})$/.exec(entry.comment)?.[1] : undefined
      const { url } = await uploadFile('import', asset, signal, originalHash)
      uploaded.set(path, url.slice('/api/assets/import/'.length))
    } catch (cause) {
      signal.throwIfAborted()
      throw new Error(`附件「${path}」导入失败。${(cause as Error).message}`, { cause })
    }
  }
  return uploaded
}

async function readZip(file: File, progress: Progress, signal: AbortSignal) {
  if (file.size < 22 || file.size > 256 * MiB) throw new Error('请选择有效且不超过 256 MiB 的 ZIP 文件。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const { documents, sources, assets } = indexZip(bytes, file.name)
  const missing = new Set<string>()
  const needed = new Map<string, Entry>()
  const edits = new Map<number, { start: number; end: number; path: string }[]>()
  let size = 0
  for (const [source, index] of sources) {
    signal.throwIfAborted()
    const links = []
    for (const { start, end, url } of documentLinks(documents[index].content)) {
      const path = localPath(source, url)
      if (path === undefined) continue
      const asset = assets.get(path)
      if (!asset && !sources.has(path)) {
        missing.add(`${source} → ${url}`)
        continue
      }
      if (asset && !needed.has(path)) {
        if (!asset.size) throw new Error(`「${path}」为空文件，无法上传。`)
        if (asset.size > 10_000_000 && !/\.(?:jpe?g|png|bmp|avif)$/i.test(path)) {
          throw new Error(`附件「${path}」超过 10 MB。`)
        }
        size += asset.size
        if (size > 256 * MiB) throw new Error('ZIP 内引用的附件解压后合计不能超过 256 MiB。')
        needed.set(path, asset)
      }
      links.push({ start, end, path })
    }
    if (links.length) edits.set(index, links)
  }

  const uploaded = await uploadAssets(bytes, needed, progress, signal)
  // 原文已排除空字符。服务端拿到整批 ID 后，先替换序号再保存正文和渲染结果。
  for (const [index, links] of edits) {
    const { content, title } = documents[index]
    let result = '', offset = 0
    for (const { start, end, path } of links) {
      const target = sources.get(path)
      const link = target === undefined
        ? `/api/assets/doc-\0${index}\0/${uploaded.get(path)}`
        : `/article/\0${target}\0`
      result += content.slice(offset, start) + link + linkSuffix(content.slice(start, end))
      if (result.length > maxContent * 2) throw new Error(`「${title}」的正文超过 200 万字。`)
      offset = end
    }
    documents[index].content = result + content.slice(offset)
  }
  if (edits.size) validate(documents)
  return { documents, assetCount: uploaded.size, missing: [...missing], resolveLinks: edits.size > 0 }
}

export async function readDocuments(file: File, progress: Progress = () => {}, signal = new AbortController().signal) {
  if (/\.zip$/i.test(file.name)) return readZip(file, progress, signal)
  if (!markdown.test(file.name)) throw new Error('请选择 Markdown 或 ZIP 文件。')
  if (file.size > maxBytes) throw new Error('文档正文不能超过 200 万字。')
  const title = file.name.replace(markdown, '').trim() || '未命名文档'
  const content = decode(new Uint8Array(await file.arrayBuffer()), file.name)
  const documents = [{ title, content, parentIndex: null }]
  validate(documents)
  return { documents, assetCount: 0, missing: [], resolveLinks: false }
}
