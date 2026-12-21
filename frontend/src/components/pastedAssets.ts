import { parseAssetName } from '../api/assetName.ts'
import { documentLinks, linkSuffix, type AssetKind } from './documentLinks.ts'

export type { AssetKind }
export type DocumentAsset = { from: number; to: number; source: string; kind: AssetKind }

export function documentAssetSource(src: string, documentId: number, origin: string): string | null {
  if (!src?.includes('/api/assets/doc-') || !/^(?:\/|https?:\/\/)/i.test(src) || /[\\\p{Cc}]/u.test(src)) return null
  try {
    const url = new URL(src, origin)
    if (url.origin !== origin || url.username || url.password) return null
    const match = /^\/api\/assets\/doc-([1-9]\d*)\/([\w.~%-]+)$/.exec(url.pathname)
    if (!match || match[1] === String(documentId) || !parseAssetName(match[2])) return null
    return url.pathname
  } catch {
    return null
  }
}

// 只替换跨文档资源的路径，保留标题、格式、属性以及查询串和锚点的原始写法。
export function findDocumentAssets(markdown: string, documentId: number, origin: string): DocumentAsset[] {
  const assets: DocumentAsset[] = []
  if (!markdown.includes('/api/assets/doc-')) return assets
  for (const { start, end, url, kind } of documentLinks(markdown)) {
    if (!kind) continue
    const source = documentAssetSource(url, documentId, origin)
    if (!source) continue
    const suffix = linkSuffix(markdown.slice(start, end))
    assets.push({ from: start, to: end - suffix.length, source, kind })
  }
  return assets
}

export function replaceDocumentAssets(markdown: string, assets: readonly DocumentAsset[], urls: ReadonlyMap<string, string>) {
  let result = '', start = 0
  for (const { from, to, source } of assets) {
    const url = urls.get(source)
    if (!url) continue
    result += markdown.slice(start, from) + url
    start = to
  }
  return result + markdown.slice(start)
}
