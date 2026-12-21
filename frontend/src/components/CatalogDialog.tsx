import { useEffect, useRef, useState } from 'react'
import { LuTrash2, LuUpload, LuX } from 'react-icons/lu'
import { request, type Book, type Category, type Library } from '../api/wiki'
import { coverInput, isSvgCover, previewCover, uploadFile } from '../api/upload'
import CategorySelect from './CategorySelect'
import Dialog from './Dialog'

export type Edit = { kind: 'category'; item?: Category } | { kind: 'book'; item?: Library['books'][number] }

export default function CatalogDialog({ edit, data, selected, close, done }: {
  edit: Edit; data: Library; selected?: number; close: () => void; done: (id: number) => void
}) {
  const category = edit.kind === 'category'
  const book = !category ? edit.item : undefined
  const item = edit.item
  const label = category ? '分类' : '手册'
  const name = category ? edit.item?.name : book?.title
  const prefix = `/${data.profile!.username}/`
  const url = `/api/${category ? 'categories' : 'books'}${item ? '/' + item.id : ''}`
  const nameInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const upload = useRef<AbortController | null>(null)
  const [cover, setCover] = useState<string | { file: File; src: string }>(item?.cover ?? '')
  const local = typeof cover !== 'string'
  const preview = local || (cover === item?.cover && cover.startsWith('/api/assets/'))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmName, setConfirmName] = useState<string>()
  const deleting = confirmName !== undefined
  const blocked = category && item && (data.books.some(b => b.categoryId === item.id)
    || data.standalone.some(d => d.categoryId === item.id))

  useEffect(() => () => upload.current?.abort(), [])
  useEffect(() => {
    if (local) return () => URL.revokeObjectURL(cover.src)
  }, [cover, local])

  function chooseCover(file: File) {
    const picture = previewCover(file)
    if (!picture) return setError(coverInput.error)
    setError('')
    setCover(picture)
  }

  async function submit() {
    setBusy(true)
    setError('')
    try {
      if (deleting) {
        if (confirmName !== name) throw new Error('名称不匹配')
        await request(book ? `${url}?expectedDocumentCount=${book.documentCount}` : url, 'DELETE')
        done(category ? 0 : selected ?? 0)
      } else {
        const fields = new FormData(nameInput.current!.form!)
        const text = (key: string) => String(fields.get(key) ?? '').trim()
        let coverUrl: string
        if (local) {
          const controller = new AbortController()
          upload.current = controller
          const target = category ? 'category-cover' : 'book-cover'
          coverUrl = (await uploadFile(target, cover.file, controller.signal)).url
        } else {
          coverUrl = cover.trim()
        }
        const common = { description: text('description'), cover: coverUrl }
        const body = category ? { ...common, name: text('name') } : {
          ...common, title: text('name'), categoryId: Number(text('category')),
          visible: item ? undefined : text('access') === 'public',
          position: Number(text('position')), path: text('path'),
        }
        const result = await request<Category | Book>(url, item ? 'PUT' : 'POST', body)
        done('categoryId' in result ? (selected ? result.categoryId : 0) : result.id)
      }
    } catch (e) {
      if (!upload.current?.signal.aborted) setError((e as Error).message)
    } finally {
      upload.current = null
      setBusy(false)
    }
  }

  const title = (deleting ? '删除' : item ? '编辑' : '新建') + label
  return <Dialog title={title} busy={busy} onDismiss={close} onConfirm={submit} initialFocusRef={nameInput}
    className={deleting ? 'modal deleting' : category ? 'modal' : 'modal book-form'}
    confirmLabel={deleting ? '确认删除' : '保存'} confirmDisabled={deleting && confirmName !== name}
    headerStart={item && !deleting && <button type="button" className="md-editor-dialog-button danger"
      aria-label="删除" title={blocked ? '需要先移走分类下的手册和独立文档' : '删除' + label} disabled={busy || blocked}
      onClick={() => { setError(''); setConfirmName('') }}><LuTrash2 aria-hidden /></button>}>
    {!deleting ? <>
      <label>{category ? '名称' : '手册名称'}<input ref={nameInput} required name="name" maxLength={category ? 80 : 120} defaultValue={name} /></label>
      {!category && <>
        <CategorySelect categories={data.categories} defaultValue={book?.categoryId ?? selected} />
        <label>访问路径<span className="path-field"><span title={prefix}>{prefix}</span>
          <input required name="path" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80} defaultValue={book?.path}
            placeholder="vue-guide" title="填写小写英文字母、数字，可用短横线分隔" />
        </span></label>
      </>}
      <label><span className="description-label" id="description-label">简介</span>
        <textarea name="description" maxLength={500} rows={category ? 3 : 2} defaultValue={item?.description}
          aria-labelledby="description-label" aria-describedby={category ? 'description-hint' : undefined} />
        {category && <small id="description-hint">支持基础 Markdown 语法</small>}
      </label>
      <div className="cover-field">
        {preview ? <div className="cover-selected">封面
          <div className="cover-preview">
            <img src={local ? cover.src : cover} alt="封面预览" data-svg={isSvgCover(local ? cover.file : cover)}
              onError={() => { if (local) setError('读取封面失败，请选择有效的图片') }} />
            <span>{local ? cover.file.name : '已上传封面'}</span>
            <button type="button" className="icon-btn" aria-label="移除封面" disabled={busy}
              onClick={() => { setCover(''); setError('') }}><LuX /></button>
          </div>
        </div> : <label>封面<input type="url" value={cover} maxLength={2048} disabled={busy}
          onChange={e => { setCover(e.target.value); setError('') }} placeholder="图片网址"
          title={category ? '留空使用默认封面' : '留空使用默认封面，外部图片网址不受手册权限保护'} /></label>}
        <input type="file" hidden ref={fileInput} accept={coverInput.accept} onChange={e => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) chooseCover(file)
        }} />
        <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}
          title={coverInput.hint} aria-label={preview ? '更换封面' : '上传封面'}>
          <LuUpload />{preview ? '更换' : '上传'}
        </button>
      </div>
      {!category && !item && <label>访问权限<select name="access" defaultValue="public">
        <option value="public">公开，所有人可阅读</option>
        <option value="hidden">隐藏，仅自己可见</option>
      </select></label>}
      {!category && <label>排序<input type="number" min={-2147483648} max={2147483647} required
        name="position" defaultValue={book?.position ?? Math.min(2147483647, (data.books.at(-1)?.position ?? 0) + 1)} /></label>}
    </> : <label>输入「{name}」确认删除{label}{book ? `及其中 ${book.documentCount} 篇文档` : ''}。此操作无法撤销。
      <input autoFocus required value={confirmName} onChange={e => setConfirmName(e.target.value)} /></label>}
    {error && <p role="alert">{error}</p>}
  </Dialog>
}
