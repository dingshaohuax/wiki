import type { Article, DocumentSummary } from '../api/wiki'

// 目录已按当前权限过滤。仅在文档和版本都匹配时复用首屏正文。
export function takeInitialDocument(chapter: DocumentSummary) {
  const data = document.getElementById('initial-document')
  if (!data) return
  data.remove()
  try {
    const doc = JSON.parse(data.textContent ?? '') as Article
    if (doc.id === chapter.id && doc.version === chapter.version && typeof doc.content === 'string') {
      return { ...chapter, content: doc.content }
    }
  } catch { /* 快照不可用时通过正文接口加载 */ }
  document.getElementById('initial-article')?.remove()
}

function readerDescription(title: string) {
  for (const paragraph of document.querySelectorAll('.reader-body p')) {
    const text = paragraph.textContent?.trim()
    if (!text) continue
    return text.replace(/^(.{120}).+$/su, '$1…')
  }
  return title
}

// 首屏沿用服务端摘要。切章时从已渲染的正文取纯文本，离开公开阅读页时清理标签。
export function syncDocumentPage(path?: string, title = '') {
  const initial = document.getElementById('initial-article')
  initial?.remove()
  const head = document.head
  const link = head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
  const meta = head.querySelector<HTMLMetaElement>('meta[name="description"]')
  if (!path) {
    link?.remove()
    meta?.remove()
    return
  }
  const canonical = link ?? document.createElement('link')
  canonical.rel = 'canonical'
  canonical.href = new URL(path, location.origin).href
  if (!link) head.append(canonical)
  if (initial && meta) return
  const summary = meta ?? document.createElement('meta')
  summary.name = 'description'
  summary.content = readerDescription(title)
  if (!meta) head.append(summary)
}
