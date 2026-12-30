import type { scrollToAnchor } from '@dingshaohuax/md-editor'
import { getDocumentSettings } from '../api/documentSettings.ts'
import { request, type Article } from '../api/wiki.ts'
import { documentAssetSource, findDocumentAssets, replaceDocumentAssets, type AssetKind, type DocumentAsset } from './pastedAssets.ts'

type RichEditor = Parameters<typeof scrollToAnchor>[0]
type AssetSource = Pick<DocumentAsset, 'source' | 'kind'>
type AssetURL = {
  source: string
  url: string
  requiresConfirmation: boolean
  sourceState?: 'deleted' | 'removed'
  sourceVisibility?: 'hidden' | 'ancestorHidden' | 'private' | 'password' | 'public'
  sourceTitle?: string
}
export type AssetEdit = {
  sources: AssetSource[]
  apply: (urls: ReadonlyMap<string, string>) => boolean
}

// 按资源地址实际指向的来源归类，包括跨手册引用。
function visibilityHints(assets: AssetURL[]) {
  const groups = new Map<string, string[]>()
  const reasons = {
    hidden: '已隐藏', ancestorHidden: '随上级隐藏', password: '需要密码访问', private: '属于私密手册',
  }
  for (const { sourceVisibility, sourceTitle } of assets) {
    if (!sourceVisibility || sourceVisibility === 'public') continue
    const reason = reasons[sourceVisibility]
    const titles = groups.get(reason) ?? []
    titles.push(sourceTitle ?? '')
    groups.set(reason, titles)
  }
  return Array.from(groups, ([reason, titles]) => titles.length === 1 && titles[0]
    ? `资源地址指向的文档《${titles[0]}》${reason}。`
    : `有 ${titles.length} 项资源的来源文档${reason}。`)
}

// 仅跨文档粘贴时读取最新设置，已打开的窗口也能跟随变更。手动整篇转换始终预检。
export async function resolvePastedAssets(id: number, sources: AssetSource[]) {
  const settings = await getDocumentSettings().catch(() => undefined)
  if (!settings || settings.referenceAssets) {
    return { reference: true, notice: settings ? '' : '暂时无法读取文档设置，已保留原引用。' }
  }
  return resolveAssets(id, sources)
}

export async function resolveAssets(id: number, sources: AssetSource[]) {
  // 同一地址可能在多个节点中出现，只核对、计数一次，所有匹配节点一起换址。
  const kinds = new Map<string, AssetKind>()
  for (const { source, kind } of sources) if (!kinds.has(source)) kinds.set(source, kind)
  const urls = [...kinds.keys()]
  const assets: AssetURL[] = []
  let missingCount = 0
  for (let i = 0; i < urls.length; i += 100) {
    const batch = await request<{ assets: AssetURL[]; missingCount: number }>(`/api/documents/${id}/assets/copy`, 'POST', {
      urls: urls.slice(i, i + 100),
    }, AbortSignal.timeout(15_000))
    assets.push(...batch.assets)
    missingCount += batch.missingCount
  }
  const skipped = urls.length - assets.length - missingCount
  const notice = [
    missingCount ? `多吉云中找不到 ${missingCount} 个原文件，原引用已失效。` : '',
    skipped ? `${skipped} 项资源暂时无法核实，保留原引用。` : '',
  ].join('')
  const replacements = new Map(assets.map(asset => [asset.source, asset.url]))
  const counts = { image: 0, audio: 0, video: 0, attachment: 0 }
  for (const [source, kind] of kinds) if (replacements.has(source)) counts[kind]++
  return {
    replacements, counts,
    requiresConfirmation: assets.some(asset => asset.requiresConfirmation),
    visibilityHints: visibilityHints(assets),
    deletedCount: assets.filter(asset => asset.sourceState === 'deleted').length,
    unmatchedCount: assets.filter(asset => asset.sourceState === 'removed').length,
    notice,
  }
}

// 富文本复制时同时提供 Markdown，源码编辑器读取纯文本也能得到媒体和附件。
export function enableAssetCopy(editor: RichEditor) {
  editor.view.setProps({
    clipboardTextSerializer(slice) {
      let hasAsset = false
      slice.content.descendants(node => {
        const kind = node.type.name
        if (kind === 'attachment' || kind === 'image' || kind === 'audio' || kind === 'video') {
          const url = kind === 'attachment' ? node.attrs.url : node.attrs.src
          if (url?.includes('/api/assets/doc-')) hasAsset = true
        }
      })
      if (!hasAsset) return ''
      // 选区两端没有完整选中的容器只是上下文，不应把局部文字和图片复制成新块。
      const content = slice.content.content.flatMap((node, i, nodes) => {
        const open = (i === 0 && slice.openStart > 0) || (i === nodes.length - 1 && slice.openEnd > 0)
        return open && node.type.name === 'customContainer' ? node.content.content : [node]
      })
      return editor.markdown?.serialize({ type: 'doc', content: content.map(node => node.toJSON()) }) ?? ''
    },
  })
}

function suffix(src: string) {
  const start = src.search(/[?#]/)
  return start === -1 ? '' : src.slice(start)
}

export function richAssetPaste(editor: RichEditor, id: number, data: DataTransfer): AssetEdit | undefined {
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
    const assets: (AssetSource & { element: Element; attr: string; value: string })[] = []
    function add(element: Element, attr: string, kind: AssetKind) {
      const value = element.getAttribute(attr)
      if (!value) return
      const source = documentAssetSource(value, id, location.origin)
      if (source) assets.push({ element, attr, value, source, kind })
    }
    // 与编辑器的 HTML 解析一致。附件读取卡片的 data-url，普通链接不参与复制。
    const selector = 'img[src], audio, video, :is(span,div)[data-upload-file-card][data-name][data-url]'
    for (const element of template.content.querySelectorAll(selector)) {
      if (element.closest('pre,code,script,style,textarea')) continue
      const tag = element.localName
      if (tag === 'img') add(element, 'src', 'image')
      else if (tag === 'audio' || tag === 'video') {
        const media = element.getAttribute('src') ? element : element.querySelector(':scope > source[src]')
        if (media) add(media, 'src', tag)
      } else if (element.getAttribute('data-name')) add(element, 'data-url', 'attachment')
    }
    if (assets.length) return {
      sources: assets,
      apply(urls) {
        for (const { element, attr, value, source } of assets) {
          const url = urls.get(source)
          if (url) element.setAttribute(attr, url + suffix(value))
        }
        return insert(() => {
          const html = template.innerHTML
          // 异步预检后原剪贴板不可再读。保留剪切标记，让编辑器区分同文档移动与复制。
          if (!template.content.querySelector('[data-md-editor-cut]')) return editor.view.pasteHTML(html)
          const clipboardData = new DataTransfer()
          clipboardData.setData('text/html', html)
          return editor.view.pasteHTML(html, new ClipboardEvent('paste', { clipboardData }))
        })
      },
    }
    if (template.content.querySelector('[data-pm-slice],pre,code')) return
  }
  const assets = findDocumentAssets(text, id, location.origin)
  if (!assets.length) return
  return {
    sources: assets,
    apply: urls => insert(() => {
      const markdown = replaceDocumentAssets(text, assets, urls)
      const content = editor.markdown?.parse(markdown).content
      if (!content?.length) return false
      // 整块粘贴交给编辑器生成副本 ID，并沿用其对嵌套位置的判断。
      if (content.some(node => node.type === 'customContainer')) return editor.view.pasteText(markdown)
      // 单段资源可直接插在光标处，无需切开当前段落。
      const inline = content.length === 1 && content[0].type === 'paragraph' && content[0].content
      return editor.commands.insertContent(inline || content)
    }),
  }
}

export function hasDocumentAssets(article: Article, origin: string): boolean {
  const has = (text: string) => findDocumentAssets(text, article.id, origin).length > 0
  return has(article.content) || !!article.blocks?.some(block => has(block.content ?? ''))
}

// 分开处理正文和各块的原始 Markdown，只换址，不把权限、密码等元数据带入编辑器。
export function existingRichAssets(editor: RichEditor, article: Article,
  onChange: (markdown: string, blocks?: { id: string; content: string }[]) => boolean): AssetEdit {
  const { doc } = editor.state
  const find = (text: string) => findDocumentAssets(text, article.id, location.origin)
  const assets = find(article.content)
  const blocks = article.blocks?.flatMap(({ id, content }) =>
    content === undefined ? [] : [{ id, content, assets: find(content) }])
  return {
    sources: assets.concat(blocks?.flatMap(block => block.assets) ?? []),
    apply(urls) {
      if (editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc) return false
      if (blocks?.length !== article.blocks?.length) return false
      return onChange(replaceDocumentAssets(article.content, assets, urls), blocks?.map(({ id, content, assets }) =>
        ({ id, content: replaceDocumentAssets(content, assets, urls) })))
    },
  }
}
