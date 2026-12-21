import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { scrollToAnchor, type EditorOutlineItem } from '@dingshaohuax/md-editor'
import { LuChevronDown, LuClock3, LuList, LuMenu, LuThumbsUp } from 'react-icons/lu'
import type { Article } from '../api/wiki'
import { enableAssetCopy } from '../components/assetCopy'
import { OutlineProgress } from '../components/ReaderOutline'
import { waitForPreviews, watchImageErrors } from './documentPage'
import { untitled } from './useDocument'

export type RichEditor = Parameters<typeof scrollToAnchor>[0]

export function useReaderNavigation() {
  const instance = useRef<RichEditor | null>(null)
  const [outline, setOutline] = useState<EditorOutlineItem[]>()
  const [previewBody, setPreviewBody] = useState<HTMLElement>()
  const [anchor, setAnchor] = useState<string | null>(null)
  const [panel, setPanel] = useState('')

  function connectEditor(editor: RichEditor) {
    if (editor.isDestroyed || !editor.view.dom.isConnected) return false
    instance.current = editor
    enableAssetCopy(editor)
    editor.once('destroy', watchImageErrors(editor.view.dom))
    if (document.getElementById('initial-article')) setPreviewBody(editor.view.dom)
    editor.view.dom.setAttribute('aria-label', '文档正文')
    return true
  }

  function resetOutline(waitForEditor: boolean) {
    setPreviewBody(undefined)
    setOutline(waitForEditor ? undefined : [])
    setAnchor(null)
  }

  useLayoutEffect(() => {
    if (previewBody) return waitForPreviews(previewBody, () => setPreviewBody(undefined))
  }, [previewBody])
  useEffect(() => {
    if (!panel) return
    const section = document.getElementById('reader-' + panel)
    const entry = section?.querySelector<HTMLElement>('[aria-current]') ?? section?.querySelector('a,button')
    if (entry instanceof HTMLElement) {
      entry.focus({ preventScroll: true })
      entry.scrollIntoView({ block: 'nearest' })
    }
    const desktop = matchMedia(panel === 'outline' ? '(width > 72rem)' : '(width >= 60rem)')
    const reset = () => setPanel('')
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector(':popover-open, dialog[open]')) closePanel()
    }
    window.addEventListener('keydown', escape)
    desktop.addEventListener('change', reset)
    return () => {
      desktop.removeEventListener('change', reset)
      window.removeEventListener('keydown', escape)
    }
  }, [panel])
  function closePanel() {
    setPanel('')
    if (panel) {
      const triggers = document.querySelectorAll<HTMLButtonElement>(`[aria-controls="reader-${panel}"]`)
      Array.from(triggers).find(button => button.offsetWidth)?.focus({ preventScroll: true })
    }
  }
  function toggleOutline() {
    setPanel(panel === 'outline' ? '' : 'outline')
  }

  function jump(id: string | null) {
    closePanel()
    requestAnimationFrame(() => {
      if (instance.current && !instance.current.isDestroyed) scrollToAnchor(instance.current, id)
    })
  }

  return { instance, connectEditor, resetOutline, outline, setOutline, anchor, setAnchor, previewBody,
    panel, setPanel, closePanel, toggleOutline, jump }
}

export function MobileChapters({ open, setPanel }: { open: boolean; setPanel: (panel: string) => void }) {
  return <button aria-controls="reader-chapters" aria-expanded={open} onClick={() => setPanel(open ? '' : 'chapters')}>
    <LuMenu />菜单
  </button>
}

export function MobileOutline({ open, onToggle, heading, compact }: {
  open: boolean; onToggle: () => void; heading?: string; compact?: boolean
}) {
  return <button className={compact ? 'reader-mobile-outline' : undefined} aria-controls="reader-outline" aria-expanded={open}
    aria-label={heading ? '本文目录，当前章节 ' + heading : '本文目录'} onClick={onToggle}>
    {compact ? <><OutlineProgress /><LuList size={10} strokeWidth={2.5} /></>
      : <><span>{heading || '目录'}</span><OutlineProgress /><LuChevronDown /></>}
  </button>
}

export function ReaderHeading({ article, voteButton }: { article: Article; voteButton?: RefObject<HTMLButtonElement | null> }) {
  return <>
    <h1 className="reader-title">{article.title.trim() || untitled}</h1>
    <div className="reader-meta">
      <LuClock3 />更新于 {new Date(article.updatedAt).toLocaleDateString('zh-CN')}
      <span>{article.content.replace(/\s/g, '').length} 字</span>
      {voteButton && <button ref={voteButton} type="button" className="artalk-page-vote-up" hidden>
        <LuThumbsUp aria-hidden="true" />
        <span className="like">点赞</span><span className="liked">已赞</span>
        <span className="artalk-page-vote-up-count" aria-live="polite" />
      </button>}
    </div>
  </>
}
