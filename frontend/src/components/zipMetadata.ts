import { ZipPassThrough } from 'fflate'

// ZIP 条目注释不改变离线文件内容，也不依赖用户保留压缩包原名。不保存访问密码。
const prefix = 'wiki-v1:'
export const markdownAttachment = 'wiki-v1:attachment'
const decoder = new TextDecoder()

export function chapterComment(title: string, hidden: boolean) {
  return prefix + JSON.stringify({ title, hidden })
}

export function chapterMetadata(text: string) {
  if (!text.startsWith(prefix)) return
  try {
    const { title, hidden } = JSON.parse(text.slice(prefix.length))
    if (typeof title === 'string' && !title.includes('\0') && typeof hidden === 'boolean') {
      return { title: title.trim() || '未命名文档', hidden }
    }
  } catch { /* 下方统一报告 */ }
  throw new Error('ZIP 的 Wiki 章节信息损坏，请重新导出。')
}

// fflate 的解压回调按中央目录顺序执行，但不提供条目注释和 CRC。这里只补读这两个字段。
export function zipMetadata(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (pos: number) => view.getUint16(pos, true)
  const u32 = (pos: number) => view.getUint32(pos, true)
  const u64 = (pos: number) => Number(view.getBigUint64(pos, true))
  const invalid = new Error('ZIP 目录损坏，请检查文件是否完整。')
  let end = bytes.length - 22
  while (end >= 0 && bytes.length - end <= 65557 && u32(end) !== 0x06054b50) end--
  if (end < 0 || end + 22 + u16(end + 20) !== bytes.length) throw invalid
  let pos = u32(end + 16)
  if (end >= 20 && u32(end - 20) === 0x07064b50) {
    const header = u64(end - 12)
    if (header + 56 > end - 20 || u32(header) !== 0x06064b50) throw invalid
    pos = u64(header + 48)
  }
  return () => {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) throw invalid
    if (u16(pos + 8) & 1) throw new Error('暂不支持加密 ZIP，请解密后重试。')
    const crc = u32(pos + 16)
    const start = pos + 46 + u16(pos + 28) + u16(pos + 30)
    pos = start + u16(pos + 32)
    if (pos > end) throw invalid
    return { crc, comment: decoder.decode(bytes.subarray(start, pos)) }
  }
}

export function checkData(name: string, bytes: Uint8Array, expected: number) {
  const stream = new ZipPassThrough(name)
  stream.ondata = () => {}
  stream.push(bytes, true)
  if ((stream.crc >>> 0) !== expected) throw new Error(`「${name}」的文件校验失败，请检查压缩包是否损坏。`)
}
