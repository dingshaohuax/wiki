import { useRef, useState, type FormEvent } from 'react'
import { LuTrash2, LuUpload, LuX } from 'react-icons/lu'
import { request, type Book, type Category, type Library } from '../api/wiki'
import CategorySelect from './CategorySelect'
import Dialog from './Dialog'

export type Edit = { kind: 'category'; item?: Category } | { kind: 'book'; item?: Library['books'][number] }
const coverTypes = ['image/jpeg', 'image/png', 'image/gif']

export default function CatalogDialog({ edit, data, selected, close, done }: {
  edit: Edit; data: Library; selected?: number; close: () => void; done: (id: number) => void
}) {
  const category = edit.kind === 'category'
  const book = !category ? edit.item : undefined
  const item = edit.item
  const label = category ? '分类' : '手册'
  const name = category ? edit.item?.name : book?.title
  const url = `/api/${category ? 'categories' : 'books'}${item ? '/' + item.id : ''}`
  const fileInput = useRef<HTMLInputElement>(null)
  const [cover, setCover] = useState<string | { name: string; src: string }>(item?.cover ?? '')
  const local = typeof cover !== 'string'
  const preview = local || (cover === item?.cover && cover.startsWith('/api/covers/'))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmName, setConfirmName] = useState<string>()
  const blocked = category && data.books.some(b => b.categoryId === item?.id)

  function chooseCover(file: File) {
    if (!coverTypes.includes(file.type)) return setError('请选择 JPG、PNG 或 GIF 图片')
    if (file.size > 5 * 1024 * 1024) return setError('封面图片不能超过 5 MiB')
    setError('')
    setBusy(true)
    const reader = new FileReader()
    const image = new Image()
    reader.onerror = image.onerror = () => {
      setError('读取封面失败，请选择有效的图片')
      setBusy(false)
    }
    image.onload = () => {
      if (image.naturalWidth * image.naturalHeight > 20_000_000) setError('封面图片不能超过 2000 万像素')
      else setCover({ name: file.name, src: image.src })
      setBusy(false)
    }
    reader.onload = () => { image.src = String(reader.result) }
    reader.readAsDataURL(file)
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const fields = new FormData(e.currentTarget)
    const text = (key: string) => String(fields.get(key) ?? '').trim()
    const common = {
      description: text('description'), cover: local ? '' : cover.trim(),
      coverImage: local ? cover.src.split(',')[1] : undefined,
    }
    const body = category ? { ...common, name: text('name') } : {
      ...common, title: text('name'), categoryId: Number(text('category')), visible: fields.has('visible'),
      position: Number(text('position')), path: text('path'),
    }
    setBusy(true)
    setError('')
    try {
      if (confirmName !== undefined) {
        if (confirmName !== name) throw new Error('名称不匹配')
        await request(url, 'DELETE')
        done(category ? 0 : selected ?? 0)
      } else {
        const result = await request<Category | Book>(url, item ? 'PUT' : 'POST', body)
        done('categoryId' in result ? (selected ? result.categoryId : 0) : result.id)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const title = (confirmName !== undefined ? '删除' : item ? '编辑' : '新建') + label
  return <Dialog title={title} close={close} busy={busy}>
    <form className={!category && confirmName === undefined ? 'book-form' : undefined} onSubmit={submit}>
      {confirmName === undefined ? <>
        <label>{label}名称<input required name="name" maxLength={category ? 80 : 120} defaultValue={name} /></label>
        {!category && <>
          <CategorySelect categories={data.categories} defaultValue={book?.categoryId ?? selected} />
          <label>访问路径<span className="path-field"><span>/book/</span>
            <input required name="path" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80} defaultValue={book?.path}
              placeholder="vue-guide" title="/book/ 后填写小写英文字母、数字，可用短横线分隔" />
          </span></label>
        </>}
        <label><span className="description-label">简介</span><textarea name="description" maxLength={500} rows={2} defaultValue={item?.description} /></label>
        <div className="cover-field">
          {preview ? <div className="cover-selected">封面
            <div className="cover-preview">
              <img src={local ? cover.src : cover} alt="封面预览" />
              <span>{local ? cover.name : '已上传封面'}</span>
              <button type="button" className="icon-btn" aria-label="移除封面" disabled={busy}
                onClick={() => { setCover(''); setError('') }}><LuX /></button>
            </div>
          </div> : <label>封面<input type="url" value={cover} maxLength={2048} disabled={busy}
            onChange={e => { setCover(e.target.value); setError('') }} placeholder="图片网址" title="留空使用默认封面" /></label>}
          <input type="file" hidden ref={fileInput} accept={coverTypes.join(',')} onChange={e => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file) chooseCover(file)
          }} />
          <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}
            title="JPG、PNG 或 GIF，最大 5 MiB" aria-label={preview ? '更换封面' : '上传封面'}>
            <LuUpload />{preview ? '更换' : '上传'}
          </button>
        </div>
        {!category && <div className="form-pair">
          <label>排序<input type="number" min={-2147483648} max={2147483647} required
            name="position" defaultValue={book?.position ?? Math.min(2147483647, (data.books.at(-1)?.position ?? 0) + 1)} /></label>
          <label className="visibility">公开手册
            <input type="checkbox" role="switch" name="visible" defaultChecked={book?.visible} />
          </label>
        </div>}
      </> : <label>输入「{name}」确认删除{label}{book ? `及其中 ${book.documentCount} 篇文档` : ''}。此操作无法撤销。
        <input autoFocus required value={confirmName} onChange={e => setConfirmName(e.target.value)} /></label>}
      {error && <p role="alert">{error}</p>}
      <footer>
        {item && confirmName === undefined && <button type="button" className="btn danger" disabled={busy || blocked}
          title={blocked ? '需要先移走分类下的手册' : ''} onClick={() => { setError(''); setConfirmName('') }}><LuTrash2 />删除</button>}
        <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
        <button className={confirmName === undefined ? 'btn primary' : 'btn destroy'}
          disabled={busy || (confirmName !== undefined && confirmName !== name)}>{confirmName !== undefined ? '确认删除' : '保存'}</button>
      </footer>
    </form>
  </Dialog>
}
