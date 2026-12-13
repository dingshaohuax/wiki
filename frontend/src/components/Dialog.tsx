import type { EditorDialogProps } from '@dingshaohuax/md-editor'
import { lazy, Suspense } from 'react'

// 打开弹窗时再加载编辑器，保持首页轻量。
const EditorDialog = lazy(async () => ({ default: (await import('@dingshaohuax/md-editor')).EditorDialog }))

export default function Dialog(props: EditorDialogProps) {
  return <Suspense><EditorDialog form className="modal" {...props} /></Suspense>
}
