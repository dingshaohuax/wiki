import type { scrollToAnchor } from '@dingshaohuax/md-editor'
import { request, type Article, type DocumentSummary } from '../api/wiki.ts'
import { documentImageSource, findDocumentImages, replaceDocumentImages } from './pastedImages.ts'

type RichEditor = Parameters<typeof scrollToAnchor>[0]
type ImageURL = {
  source: string
  url: string
  requiresConfirmation: boolean
  sourceState?: 'deleted' | 'removed'
  sourceVisibility?: 'hidden' | 'ancestorHidden' | 'private' | 'password' | 'public'
  sourceTitle?: string
}
export type ImageEdit = {
  sources: string[]
  apply: (urls: ReadonlyMap<string, string>) => boolean
}

// 图片的站内地址可能指向另一篇文档，不能按复制时打开的章节推断权限。
function visibilityHints(images: ImageURL[], documents: DocumentSummary[]) {
  const groups = new Map<string, string[]>()
  const byId = new Map(documents.map(doc => [doc.id, doc]))
  for (const image of images) {
    if (!image.requiresConfirmation || image.sourceState === 'deleted') continue
    let { sourceVisibility, sourceTitle } = image
    // 兼容只返回确认标记的旧接口。同一手册可从目录区分直接隐藏和随上级隐藏。
    if (!sourceVisibility) {
      const doc = byId.get(Number(image.source.match(/^\/api\/assets\/doc-(\d+)\//)?.[1]))
      sourceTitle = doc?.title
      if (doc && !doc.visible) sourceVisibility = 'hidden'
      else {
        let parent = doc?.parentId
        for (let depth = 0; parent && depth < byId.size; depth++) {
          const ancestor = byId.get(parent)
          if (!ancestor) break
          if (!ancestor.visible) { sourceVisibility = 'ancestorHidden'; break }
          parent = ancestor.parentId
        }
      }
    }
    if (sourceVisibility === 'public' || (!sourceVisibility && image.sourceState === 'removed')) continue
    const reason = sourceVisibility === 'hidden' ? '已隐藏'
      : sourceVisibility === 'ancestorHidden' ? '随上级隐藏'
      : sourceVisibility === 'password' ? '需要密码访问'
      : sourceVisibility === 'private' ? '属于私密手册' : '未公开'
    const titles = groups.get(reason) ?? []
    titles.push(sourceTitle ?? '')
    groups.set(reason, titles)
  }
  return Array.from(groups, ([reason, titles]) => titles.length === 1 && titles[0]
    ? `图片地址指向的文档《${titles[0]}》${reason}。`
    : `有 ${titles.length} 张图片的来源文档${reason}。`)
}

export async function resolveImages(id: number, sources: string[], documents: DocumentSummary[] = []) {
  const urls = [...new Set(sources)]
  const images: ImageURL[] = []
  let missingCount = 0
  for (let i = 0; i < urls.length; i += 100) {
    const batch = await request<{ images: ImageURL[]; missingCount: number }>(`/api/documents/${id}/assets/copy`, 'POST', {
      urls: urls.slice(i, i + 100),
    }, AbortSignal.timeout(15_000))
    images.push(...batch.images)
    missingCount += batch.missingCount ?? 0
  }
  const skipped = urls.length - images.length - missingCount
  const notice = [
    missingCount ? `多吉云中找不到 ${missingCount} 张原图，原引用已失效。` : '',
    skipped ? `${skipped} 张图片暂时无法核实，保留原引用。` : '',
  ].join('')
  return {
    replacements: new Map(images.map(image => [image.source, image.url])),
    requiresConfirmation: images.some(image => image.requiresConfirmation),
    visibilityHints: visibilityHints(images, documents),
    deletedCount: images.filter(image => image.sourceState === 'deleted').length,
    unmatchedCount: images.filter(image => image.sourceState === 'removed').length,
    notice,
  }
}

// 富文本复制时同时提供 Markdown，源码编辑器读取纯文本也能得到图片。
export function enableImageCopy(editor: RichEditor) {
  editor.view.setProps({
    clipboardTextSerializer(slice) {
      let hasImage = false
      slice.content.descendants(node => {
        if (node.type.name === 'image' && node.attrs.src?.includes('/api/assets/doc-')) hasImage = true
      })
      if (!hasImage) return ''
      return editor.markdown?.serialize({ type: 'doc', content: slice.content.toJSON() }) ?? ''
    },
  })
}

function suffix(src: string) {
  const start = src.search(/[?#]/)
  return start === -1 ? '' : src.slice(start)
}

export function richImagePaste(editor: RichEditor, id: number, data: DataTransfer): ImageEdit | undefined {
  const { doc, selection } = editor.state
  if (selection.$from.parent.type.spec.code || selection.$from.marks().some(mark => mark.type.spec.code)) return
  const html = data.getData('text/html')
  const text = data.getData('text/plain')
  if (!html.includes('/api/assets/doc-') && !text.includes('/api/assets/doc-')) return

  function insert(paste: () => boolean) {
    if (editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc) return false
    if (!selection.eq(editor.state.selection)) editor.view.dispatch(editor.state.tr.setSelection(selection))
    return paste()
  }

  // template 不会加载剪贴板里的资源。保留原始切片中的格式、图片尺寸和选区信息。
  if (html) {
    const template = document.createElement('template')
    template.innerHTML = html
    const images: { img: Element; source: string; src: string }[] = []
    for (const img of template.content.querySelectorAll('img[src]')) {
      if (img.closest('pre,code')) continue
      const src = img.getAttribute('src')!
      const source = documentImageSource(src, id, location.origin)
      if (source) images.push({ img, src, source })
    }
    if (images.length) return {
      sources: images.map(image => image.source),
      apply(urls) {
        for (const { img, source, src } of images) {
          const url = urls.get(source)
          if (url) img.setAttribute('src', url + suffix(src))
        }
        return insert(() => editor.view.pasteHTML(template.innerHTML))
      },
    }
    if (template.content.querySelector('[data-pm-slice],pre,code')) return
  }
  const images = findDocumentImages(text, id, location.origin)
  if (!images.length) return
  return {
    sources: images.map(image => image.source),
    apply: urls => insert(() => {
      const markdown = replaceDocumentImages(text, images, urls)
      const content = editor.markdown?.parse(markdown).content
      if (!content?.length) return false
      // 单段图片可直接插在光标处，无需切开当前段落。
      const inline = content.length === 1 && content[0].type === 'paragraph' && content[0].content
      return editor.commands.insertContent(inline || content)
    }),
  }
}

// 整篇转换只改原 Markdown 中的地址，避免重新序列化时丢失注释、空行或命名引用。
export function existingRichImages(editor: RichEditor, article: Article, onChange: (raw: string) => void): ImageEdit {
  const { doc } = editor.state
  const images = findDocumentImages(article.content, article.id, location.origin)
  return {
    sources: images.map(image => image.source),
    apply(urls) {
      if (editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc) return false
      const raw = replaceDocumentImages(article.content, images, urls)
      if (!editor.commands.setContent(raw, { contentType: 'markdown', emitUpdate: false })) return false
      onChange(raw)
      return true
    },
  }
}
