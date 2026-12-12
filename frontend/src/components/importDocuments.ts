type Imported = { title: string; content: string; parentIndex: number | null }
type Chapter = { name: string; bodies: string[]; children: Map<string, Chapter> }

const markdown = /\.(?:md|markdown)$/i
const numbered = /-[1-9]\d*$/
const MiB = 1024 * 1024
const maxContent = 2_000_000
const maxBytes = maxContent * 4 + 3 // UTF-8 最多四字节，另留文件头 BOM。
const decoder = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()

function decode(bytes: Uint8Array, name: string) {
  let text: string
  try {
    text = decoder.decode(bytes)
  } catch {
    throw new Error(`「${name}」需要是 UTF-8 编码的 Markdown 文本。`)
  }
  if (text.includes('\0')) throw new Error(`「${name}」包含无效的空字符。`)
  if (text.length > maxContent) {
    let length = 0
    for (const _ of text) if (++length > maxContent) throw new Error(`「${name}」的正文超过 200 万字。`)
  }
  return text
}

async function readZip(file: File): Promise<Imported[]> {
  if (file.size < 22 || file.size > 256 * MiB) throw new Error('请选择有效且不超过 256 MiB 的 ZIP 文件。')
  const { unzipSync } = await import('fflate')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const entries = new Map<string, { name: string; size: number }>()
  let count = 0, total = 0
  let files: ReturnType<typeof unzipSync>
  try {
    files = unzipSync(bytes, { filter({ name, size, originalSize, compression }) {
      if (++count > 4096) throw new Error('ZIP 内文件数不能超过 4,096 个。')
      const path = name.replaceAll('\\', '/').normalize('NFC')
      const parts = path.split('/').filter(part => part && part !== '.')
      if (/^(?:\/|[a-z]:)/i.test(path) || /[\x00-\x1f\x7f]/.test(path) || parts.includes('..')
        || path.length > 4096 || parts.length > 64) throw new Error('ZIP 包含无效的文件路径。')
      if (!markdown.test(path) || parts.some(part => part === '__MACOSX' || part.startsWith('._'))) return false
      const key = parts.join('/')
      if (entries.has(key)) throw new Error(`ZIP 包含重复路径「${key}」。`)
      if (entries.size >= 1000) throw new Error('一次最多导入 1,000 篇文档。')
      if (!Number.isSafeInteger(size) || size < 0 || size > bytes.length || !Number.isSafeInteger(originalSize)
        || originalSize < 0 || (compression === 0 && size !== originalSize)) throw new Error('ZIP 文件数据不完整。')
      if (originalSize > maxBytes) throw new Error(`「${key}」的正文超过 200 万字。`)
      total += originalSize
      if (total > 20 * MiB + 3 * (entries.size + 1)) throw new Error('一次导入的文档总大小不能超过 20 MiB。')
      entries.set(key, { name, size: originalSize })
      return true
    } })
  } catch (error) {
    if (error instanceof Error && !('code' in error)) throw error
    throw new Error('无法解压 ZIP，请检查文件是否完整。')
  }
  if (!entries.size) throw new Error('ZIP 中没有 Markdown 文件。')

  const roots = new Map<string, Chapter>()
  let allNumbered = true
  for (const [path, { name, size }] of entries) {
    if (files[name]?.length !== size) throw new Error('ZIP 文件数据不完整。')
    let children = roots
    const parts = path.replace(markdown, '').split('/')
    for (const [index, part] of parts.entries()) {
      allNumbered &&= numbered.test(part)
      const node: Chapter = children.get(part) ?? { name: part, bodies: [], children: new Map() }
      children.set(part, node)
      children = node.children
      if (index === parts.length - 1) node.bodies.push(decode(files[name], name))
    }
  }

  const archive = file.name.replace(/(?: \(\d+\))?\.zip$/i, '').normalize('NFC')
  const exported = allNumbered && (archive === '全部章节' ||
    [...roots.values()].some(node => node.children.size && node.name.replace(numbered, '') === archive))
  const docs: Imported[] = []
  function append(node: Chapter, parentIndex: number | null) {
    const title = (exported ? node.name.replace(numbered, '') : node.name).trim() || '未命名文档'
    const children = [...node.children.values()]
    // 目录有同名文档时优先使用，否则将 index 或 README 作为目录正文。
    const leaf = (name: string) => children.find(c => c.name.toLowerCase() === name && c.bodies.length === 1 && !c.children.size)
    const heading = node.bodies.length ? undefined : leaf('index') ?? leaf('readme')
    const index = docs.length
    for (const content of node.bodies.length ? node.bodies : heading?.bodies ?? ['']) {
      if (docs.length >= 1000) throw new Error('包含目录在内，一次最多导入 1,000 篇文档。')
      docs.push({ title, content, parentIndex })
    }
    for (const child of children) if (child !== heading) append(child, index)
  }
  for (const root of roots.values()) append(root, null)
  return docs
}

export async function readDocuments(file: File): Promise<Imported[]> {
  let docs: Imported[]
  if (/\.zip$/i.test(file.name)) {
    docs = await readZip(file)
  } else {
    if (!markdown.test(file.name)) throw new Error('请选择 Markdown 或 ZIP 文件。')
    if (file.size > maxBytes) throw new Error('文档正文不能超过 200 万字。')
    const title = file.name.replace(markdown, '').trim() || '未命名文档'
    const content = decode(new Uint8Array(await file.arrayBuffer()), file.name)
    docs = [{ title, content, parentIndex: null }]
  }
  let total = 0, payload = 0
  for (const doc of docs) {
    const { title, content } = doc
    if ([...title].length > 180) throw new Error('文档标题不能超过 180 个字符。')
    total += encoder.encode(title).length + encoder.encode(content).length
    payload += encoder.encode(JSON.stringify(doc)).length + 1
    if (total > 20 * MiB) throw new Error('一次导入的标题和正文合计不能超过 20 MiB。')
    if (payload + 1024 > 32 * MiB) throw new Error('导入请求超过 32 MiB，请拆分后重试。')
  }
  return docs
}
