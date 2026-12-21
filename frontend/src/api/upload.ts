import { convertibleImageType, prepareImage, webpName } from './uploadImage.ts'
import { parseAssetName } from './assetName.ts'
import { request } from './wiki.ts'
import type { EditorAsset } from '@dingshaohuax/md-editor'

const svgType = 'image/svg+xml'
export const coverTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', svgType]
export const coverInput = {
  accept: [...coverTypes, '.svg'].join(','),
  error: '请选择 JPG、PNG、WebP、GIF 或 SVG 图片',
  hint: '支持 JPG、PNG、WebP、GIF 和 SVG。SVG 原样保存，每张图片处理后不超过 5 MiB。',
}
type Target = number | 'import' | 'book-cover' | 'category-cover' | 'site-icon' | 'profile-avatar' | 'profile-banner'
type Asset = { url: string; size: number; contentType: string }

export class StorageQuotaError extends Error {
  readonly remainingBytes: number
  readonly requiredBytes: number

  constructor(message: string, remainingBytes: number, requiredBytes: number) {
    super(message)
    this.remainingBytes = remainingBytes
    this.requiredBytes = requiredBytes
  }
}

function uploadType(file: File) {
  // 部分系统未注册 SVG 类型。仅在缺少明确类型时按扩展名补全，文件内容由服务端校验。
  if ((!file.type || file.type === 'application/octet-stream') && /\.svg$/i.test(file.name)) return svgType
  return file.type || 'application/octet-stream'
}

// 本地预览使用 blob 地址，需从原文件判断格式。已保存的图片只看路径，忽略签名和片段。
export function isSvgCover(source: string | File) {
  return typeof source === 'string' ? /\.svg$/i.test(source.split(/[?#]/, 1)[0]) : uploadType(source) === svgType
}

export function previewCover(file: File) {
  const type = uploadType(file)
  if (!coverTypes.includes(type)) return
  const blob = file.type === type ? file : file.slice(0, file.size, type)
  return { file, src: URL.createObjectURL(blob) }
}

function isCover(target: Target) {
  return typeof target === 'string' && target !== 'import'
}

function checkSize(target: Target, size: number) {
  if (!isCover(target)) {
    if (size > 10_000_000) throw new Error('上传文件不能超过 10 MB。')
  } else if (size > 5 * 1024 * 1024) throw new Error('封面图片不能超过 5 MiB')
}

async function checkCoverPixels(file: File) {
  const src = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = src
    await image.decode().catch(() => { throw new Error('读取封面失败，请选择有效的图片') })
    if (image.naturalWidth * image.naturalHeight > 20_000_000) throw new Error('封面图片不能超过 2000 万像素')
  } finally {
    URL.revokeObjectURL(src)
  }
}

// Web Crypto 一次读取整个文件，批量粘贴时逐个计算原文件哈希。
let hashing = Promise.resolve()
function sourceHash(file: File, signal: AbortSignal) {
  const result = hashing.then(async () => {
    signal.throwIfAborted()
    const bytes = await file.arrayBuffer()
    signal.throwIfAborted()
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return btoa(String.fromCharCode(...new Uint8Array(digest, 0, 16)))
      .slice(0, 22).replace(/\+/g, '-').replace(/\//g, '_')
  })
  hashing = result.then(() => {}, () => {})
  return result
}

async function lookupAsset(url: string, signal: AbortSignal): Promise<Asset | null> {
  const message = '查询已有附件失败，请稍后重试。'
  const res = await fetch(url, { cache: 'no-store', signal }).catch(cause => {
    signal.throwIfAborted()
    throw new Error(message, { cause })
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(data?.detail || message)
  }
  // 仅空对象表示未命中，不能在查询出错时继续上传。
  if (!Object.keys(data).length) return null
  if (typeof data.url !== 'string' || !data.url || !Number.isSafeInteger(data.size)
    || data.size <= 0 || typeof data.contentType !== 'string' || !data.contentType) throw new Error(message)
  return data
}

async function resolveAsset(target: Target, source: File, hash: string, signal: AbortSignal, originalHash?: string): Promise<Asset> {
  const path = isCover(target) ? `/api/assets/${target}` : `/api/documents/${target}/assets`
  const hint = target === 'import' && originalHash && originalHash !== hash ? '&originalHash=' + encodeURIComponent(originalHash) : ''
  const existing = hash && await lookupAsset(`${path}?hash=${hash}${hint}`, signal)
  if (existing) return existing
  const file = await prepareImage(source, signal)
  signal.throwIfAborted()
  checkSize(target, file.size)
  const contentType = uploadType(file)
  // 转码时已限制像素数。原样保留的位图仍需检查，SVG 可仅指定 viewBox。
  if (isCover(target) && file === source && contentType !== svgType) await checkCoverPixels(file)
  signal.throwIfAborted()
  const params = new URLSearchParams({ filename: file.name })
  if (hash && file !== source) params.set('sourceHash', hash)
  const res = await fetch(`${path}?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: file,
    signal,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.url) {
    const message = data?.detail || '附件上传失败，请稍后重试。'
    if (res.status === 409 && data?.code === 'storage_quota_exceeded') {
      const { remainingBytes, requiredBytes } = data
      if (Number.isSafeInteger(remainingBytes) && remainingBytes >= 0 &&
        Number.isSafeInteger(requiredBytes) && requiredBytes > remainingBytes) {
        throw new StorageQuotaError(message, remainingBytes, requiredBytes)
      }
    }
    throw new Error(message)
  }
  return { url: data.url, size: data.size ?? file.size, contentType: data.contentType || contentType }
}

const uploads = new Map<string, { result: Promise<Asset>; controller: AbortController; users: number }>()

// 同一文档内的并发上传共用请求。封面要分别绑定访问权限，每次单独取链接。
function sharedAsset(target: number, file: File, hash: string, signal: AbortSignal) {
  const key = target + ':' + hash
  let task = uploads.get(key)
  if (!task) {
    const controller = new AbortController()
    task = { result: resolveAsset(target, file, hash, controller.signal), controller, users: 0 }
    uploads.set(key, task)
  }
  task.users++
  return new Promise<Asset>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    task.result.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  }).finally(() => {
    if (--task.users === 0) {
      uploads.delete(key)
      if (signal.aborted) task.controller.abort()
    }
  })
}

// 只接受当前用途的单段资源名。仅为校验解码文件名，保存时保留服务端的原始转义。
function validAssetURL(target: Target, url: string) {
  const prefix = `/api/assets/${typeof target === 'number' ? 'doc-' + target : target}/`
  if (typeof url !== 'string' || !url.startsWith(prefix)) return false
  const ref = url.slice(prefix.length)
  const object = isCover(target) ? /^[1-9]\d*-[A-Z2-7]+\.(.+)$/.exec(ref)?.[1] : ref
  return !!object && !!parseAssetName(object)
}

// 站内绝对地址也可能来自别的文档，仍走原有的跨文档引用流程。
export function externalAssetURL(src: string, origin: string) {
  if (!src || !/^(?:https?:)?\/\/[^/]/i.test(src) || /[\\\p{Cc}]/u.test(src)) return null
  try {
    const url = new URL(src, origin)
    if (url.origin === origin || url.username || url.password || url.port) return null
    if (/(?:^|\.)(?:localhost|local|internal)\.?$/i.test(url.hostname)) return null
    return url
  } catch {
    return null
  }
}

export async function transferAsset(id: number, kind: EditorAsset['kind'], source: URL, signal: AbortSignal) {
  // 查询串可能用于签名，仅在下载时传递。保留音视频播放时间等浏览器片段。
  const url = source.href.split('#')[0]
  const asset = await request<Asset>('/api/documents/' + id + '/assets/external', 'POST', { url, kind }, signal)
  signal.throwIfAborted()
  if (!validAssetURL(id, asset?.url)) throw new Error('文件服务未返回有效的站内地址，请重试。')
  return asset.url + source.hash
}

export async function uploadFile(target: Target, file: File, signal: AbortSignal, originalHash?: string) {
  signal.throwIfAborted()
  if (!file.size) throw new Error('请选择非空文件。')
  if (isCover(target) && !coverTypes.includes(uploadType(file))) throw new Error(coverInput.error)
  const convertible = convertibleImageType(file)
  if (!convertible) checkSize(target, file.size)
  const hash = globalThis.crypto?.subtle ? await sourceHash(file, signal) : ''
  signal.throwIfAborted()
  const { url, size, contentType: type } = await (hash && typeof target === 'number'
    ? sharedAsset(target, file, hash, signal)
    : resolveAsset(target, file, hash, signal, originalHash))
  signal.throwIfAborted()
  checkSize(target, size)
  if (!validAssetURL(target, url)) throw new Error('文件服务未返回有效的站内地址，请重试。')
  const name = convertible && type === 'image/webp' ? webpName(file.name) : file.name
  return { url, file: { name, size, type } }
}
