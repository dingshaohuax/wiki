import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { EditorAsset } from '@dingshaohuax/md-editor'
import { LuCloudUpload, LuLoaderCircle } from 'react-icons/lu'
import { externalAssetURL, transferAsset } from '../api/upload'
import type { RichEditor } from '../pages/readerNavigation'

type Report = (error?: { state: 'error'; message: string }) => void

// 悬浮菜单移出后会卸载。请求跟随当前文档，只有原节点仍在时才替换地址。
export default function useAssetAction(id: number | undefined, instance: RefObject<RichEditor | null>, report: Report) {
  const [pending, setPending] = useState<EditorAsset['node'][]>([])
  const controller = useRef<AbortController>(null)
  useLayoutEffect(() => {
    if (!id) return
    const current = new AbortController()
    controller.current = current
    return () => {
      current.abort()
      setPending([])
    }
  }, [id])

  const render = useCallback((asset: EditorAsset) => {
    const source = externalAssetURL(asset.url, location.origin)
    if (!id || !source) return null
    const { node, kind } = asset
    const busy = pending.includes(node)
    const label = busy ? '正在转存…' : '转为本站资源'

    const transfer = async () => {
      const signal = controller.current?.signal
      if (!signal || signal.aborted || busy) return
      // 让快捷键可直接撤销。只在点击时聚焦，下载结束时用户可能已经移到别处。
      instance.current?.view.focus()
      report()
      setPending(list => [...list, node])
      try {
        const url = await transferAsset(id, kind, source, signal)
        if (!asset.replace(url)) throw new Error('原资源已变化，请重新选择。')
      } catch (error) {
        if (signal.aborted) return
        const message = error instanceof Error && error.name === 'Error' ? error.message : '转存失败，请稍后重试。'
        report({ state: 'error', message })
      } finally {
        if (!signal.aborted) setPending(list => list.filter(item => item !== node))
      }
    }

    return <button type="button" title={label} aria-label={label} disabled={busy} aria-busy={busy}
      className={kind === 'attachment' ? 'md-editor-attachment-action asset-transfer' : 'asset-transfer'}
      onMouseDown={event => event.preventDefault()} onClick={transfer}>
      {busy ? <LuLoaderCircle aria-hidden="true" /> : <LuCloudUpload aria-hidden="true" />}
    </button>
  }, [id, instance, pending, report])

  return { action: id ? render : undefined, transferring: pending.length > 0 }
}
