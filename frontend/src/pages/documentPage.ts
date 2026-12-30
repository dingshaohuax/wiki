import type { Article, DocumentSummary } from '../api/wiki'

function discardInitialArticle() {
  document.getElementById('initial-article')?.remove()
  document.documentElement.removeAttribute('data-initial-article')
  finishReaderBoot()
}

export function finishReaderBoot() {
  document.documentElement.removeAttribute('data-reader-booting')
}

// 目录已按当前权限过滤。仅在文档和版本都匹配时复用首屏正文。
export function takeInitialDocument(chapter: DocumentSummary) {
  const data = document.getElementById('initial-document')
  if (!data) return discardInitialArticle()
  data.remove()
  try {
    const doc = JSON.parse(data.textContent ?? '') as Article
    if (doc.id === chapter.id && doc.version === chapter.version && typeof doc.content === 'string') {
      return { ...chapter, content: doc.content }
    }
  } catch { /* 快照不可用时通过正文接口加载 */ }
  discardInitialArticle()
}

// 空 alt 的破图可能缩成 0×0。只标记编辑器的展示层，保留原图供选中、替换和复制。
export function watchImageErrors(body: HTMLElement) {
  const selector = '[data-node="image"] [data-resize-wrapper] > img'
  function showError(image: HTMLImageElement) {
    const wrapper = image.parentElement!
    const alt = image.alt.trim()
    wrapper.role = 'img'
    wrapper.ariaLabel = alt ? `图片加载失败（${alt}）` : '图片加载失败'
  }
  function onImage({ target, type }: Event) {
    if (!(target instanceof HTMLImageElement) || !target.matches(selector)) return
    if (type === 'error') return showError(target)
    // 更换地址时编辑器可能复用原节点。
    const wrapper = target.parentElement!
    if (wrapper.role === 'img') {
      wrapper.role = null
      wrapper.ariaLabel = null
    }
  }
  body.addEventListener('error', onImage, true)
  body.addEventListener('load', onImage, true)
  // onCreate 前已失败的图片不会再派发 error。
  for (const image of body.querySelectorAll<HTMLImageElement>(selector)) {
    if (image.complete && !image.naturalWidth) showError(image)
  }
  return () => {
    body.removeEventListener('error', onImage, true)
    body.removeEventListener('load', onImage, true)
  }
}

// 编辑器创建时 Mermaid 等异步预览可能还没排版。只在首屏等待，避免阻塞后续切章。
export function waitForPreviews(body: HTMLElement, reveal: () => void) {
  const pending = () => body.querySelector('[aria-busy="true"]')
  if (!pending()) return reveal()
  const observer = new MutationObserver(() => {
    if (!pending()) reveal()
  })
  observer.observe(body, { subtree: true, childList: true, attributeFilter: ['aria-busy'] })
  const timeout = window.setTimeout(reveal, 3000)
  return () => {
    observer.disconnect()
    window.clearTimeout(timeout)
  }
}

function outsideSecret(element: Element) {
  return !element.closest('[data-md-editor-container="secret"]')
}

function revealReader(initial: HTMLElement) {
  if (!window.scrollY || location.hash || document.documentElement.hasAttribute('data-reader-booting')) {
    return discardInitialArticle()
  }
  // 超时后用户可能已经读到某一节。以正文标题为参照，排除文档名。
  const selector = 'h1, h2, h3, h4, h5, h6'
  const body = initial.querySelector('.initial-body')
  if (!body) return discardInitialArticle()
  const headings = body.querySelectorAll(selector)
  const readingTop = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  let index = headings.length - 1
  while (index >= 0 && headings[index].getBoundingClientRect().top > readingTop) index--
  const top = headings[index]?.getBoundingClientRect().top
  discardInitialArticle()
  if (top === undefined) return
  // 服务端首屏没有块内标题，需从同一组公开标题中恢复位置。
  const rendered = document.querySelector('.reader-body .md-editor-content')?.querySelectorAll(selector)
  const heading = rendered && Array.from(rendered).filter(outsideSecret)[index]
  if (heading) window.scrollBy({ top: heading.getBoundingClientRect().top - top, behavior: 'instant' })
}

function readerDescription(title: string) {
  for (const paragraph of document.querySelectorAll('.reader-body p')) {
    if (!outsideSecret(paragraph)) continue
    const text = paragraph.textContent?.trim()
    if (!text) continue
    return text.replace(/^(.{120}).+$/su, '$1…')
  }
  return title
}

// 首屏沿用服务端摘要。切章时从已渲染的正文取纯文本，离开公开阅读页时清理标签。
export function syncDocumentPage(path?: string, title = '') {
  const initial = document.getElementById('initial-article')
  if (initial) revealReader(initial)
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
