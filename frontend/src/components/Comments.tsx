import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { default as Artalk, CommentData, Editor } from 'artalk'
import { commentDraftKey, request, type Article, type Profile } from '../api/wiki'
import { guestbookURL } from '../api/paths'
import Dialog from './Dialog'
import { GuestbookSkeleton } from './LibrarySkeleton'

const moods = ['漫游', '看海', '追风', '听雨', '潜水', '晒太阳', '发呆', '探险', '散步', '赶海', '听风', '赏月']
const animals = ['海鸥', '小鲸鱼', '河豚', '海獭', '企鹅', '白鹭', '海星', '海豹', '螃蟹', '海豚', '小海龟', '水母']

function rollName(input: HTMLInputElement) {
  const pick = (items: string[]) => items[Math.floor(Math.random() * items.length)]
  const previous = input.value
  do { input.value = pick(moods) + '的' + pick(animals) } while (input.value === previous)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

type CommentAction = { comment: CommentData; deleting: boolean }

function CommentDialog({ action, done, close }: {
  action: CommentAction; done: (content: string) => void; close: () => void
}) {
  const { comment, deleting } = action
  const [content, setContent] = useState(comment.content)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const label = comment.page_key.startsWith('/doc/') ? '评论' : '留言'

  async function submit() {
    setBusy(true)
    setError('')
    try {
      const url = `/api/comments/${comment.id}?pageKey=${encodeURIComponent(comment.page_key)}`
      if (deleting) await request(url, 'DELETE')
      else await request(url, 'PUT', { content, original: comment.content })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
      return
    }
    done(content)
  }

  return <Dialog title={(deleting ? '删除' : '编辑') + label} busy={busy} onDismiss={close} onConfirm={submit}
    className={deleting ? 'modal deleting' : 'modal'} cancelRef={cancel} initialFocusRef={deleting ? cancel : input}
    confirmLabel={deleting ? '确认删除' : '保存'} confirmDisabled={!deleting && (!content.trim() || content === comment.content)}>
    {deleting ? <>
      <p>确定删除「{comment.nick}」的这条{label}及其全部回复吗？删除后无法恢复。</p>
      <small className="comment-preview">{comment.content}</small>
    </> : <label>{comment.nick}的{label}
      <textarea ref={input} required rows={6} disabled={busy} value={content}
        onChange={e => setContent(e.target.value)} />
    </label>}
    {error && <p role="alert">{error}</p>}
  </Dialog>
}

export default function Comments({ server, site, userId, dark, article, guestbookOwner, voteButton, canManage }: {
  server: string; site: string; userId: number; dark: boolean; article?: Article; voteButton?: RefObject<HTMLButtonElement | null>; canManage?: boolean
  guestbookOwner?: Pick<Profile, 'id' | 'username'>
}) {
  const root = useRef<HTMLDivElement>(null)
  const instance = useRef<Artalk | null>(null)
  const [ui, setUI] = useState<ReturnType<Editor['getUI']>>()
  const [action, setAction] = useState<CommentAction>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [listReady, setListReady] = useState(false)
  const pageKey = article ? '/doc/' + article.id : guestbookURL(guestbookOwner?.id)
  const pageTitle = article?.title ?? (guestbookOwner ? `@${guestbookOwner.username} 的留言板` : '全站留言板')
  const currentDark = useEffectEvent(() => dark)

  useEffect(() => {
    let active = true
    const vote = voteButton?.current
    async function load() {
      const [{ default: Artalk }] = await Promise.all([import('artalk'), import('artalk/Artalk.css')])
      if (!active || !root.current) return
      const draftKey = commentDraftKey(server, site, pageKey, userId)
      const draft = localStorage.getItem(draftKey) || ''
      const widget = Artalk.init({
        el: root.current, server: import.meta.env.DEV ? location.origin + '/artalk' : server,
        site, pageKey, pageTitle, locale: 'zh-CN',
        darkMode: currentDark(), pvAdd: false, pageVote: !!vote, uaBadge: false,
        avatarURLBuilder: () => '/covers/sea.svg',
        placeholder: article ? '对这篇文档有什么想法？' + (canManage ? '' : '评论发出后无法修改，请仔细检查再发表。')
          : guestbookOwner ? `给 @${guestbookOwner.username} 公开留言…` : '给本站公开留言…',
        sendBtn: article ? '发表评论' : '发表留言',
        beforeSubmit(editor, next) {
          if (editor.getState() === 'edit') return next()
          const { $name, $email } = editor.getUI()
          if (!$email.reportValidity()) return
          if (!$name.value.trim()) rollName($name)
          // Artalk 可能从旧资料自动补回网址，提交时只使用当前可见字段。
          widget.ctx.inject('user').update({ name: $name.value.trim(), email: $email.value.trim(), link: '' })
          next()
        },
      })
      instance.current = widget
      if (canManage) widget.on('comment-rendered', node => {
        for (const deleting of [false, true]) {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'atk-common-action-btn wiki-comment-action'
          button.textContent = deleting ? '删除' : '编辑'
          button.onclick = () => setAction({ comment: node.getData(), deleting })
          node.getRender().$actions.append(button)
        }
      })
      let registering = false
      widget.on('list-fetched', async ({ data }) => {
        if (!active) return
        // 首次取回列表后才知道评论是否开放，后续刷新不再收起编辑器。
        setListReady(true)
        if (!vote || !data?.page) return
        // 未登记的页面 ID 为 0，Artalk 无法投票。仅首次阅读时登记一次，再取回页面 ID。
        vote.hidden = !data.page.id
        if (data.page.id || registering) return
        registering = true
        try {
          const result = await widget.ctx.getApi().pages.logPv({
            page_key: pageKey, page_title: pageTitle, site_name: site,
          })
          if (active && result.data.pv) widget.reload()
        } catch {
          // 登记失败时保持点赞隐藏，评论仍可使用。
        }
      })
      widget.on('created', () => {
        // Artalk 会在昵称和邮箱填好后显示通知中心，Wiki 只保留独立后台入口。
        widget.getEl().querySelector('[data-action="open-sidebar"]')?.remove()
        // 在远端配置合并后设置一次，避免 Artalk 重复拼接表情数组。
        const items = Array.from('😀😄😊🤣😍🥰😅😎😮🤔😢🙌👍👏👌🤝🙏🎉💡📚✅🌱🌻🚀', val => ({ val }))
        widget.update({ emoticons: [{ name: '表情', type: 'emoji', items }] })
      })
      widget.on('mounted', () => queueMicrotask(() => {
        if (!active) return
        widget.setDarkMode(currentDark())
        const editor = widget.ctx.inject('editor')
        const ui = editor.getUI()
        ui.$link.remove()
        ui.$name.setAttribute('aria-label', '昵称')
        ui.$email.required = true
        ui.$email.placeholder = '邮箱（必填）'
        ui.$email.setAttribute('aria-label', ui.$email.placeholder)
        if (!ui.$name.value.trim()) rollName(ui.$name)
        setUI(ui)
        // Artalk 2.10.1 默认在全站共用一份草稿，切章和留言板需要各自恢复。
        editor.getPlugins()?.getEvents().on('content-updated', value => {
          if (value) localStorage.setItem(draftKey, value)
          else localStorage.removeItem(draftKey)
          localStorage.removeItem('ArtalkContent')
        })
        if (editor.getContentRaw() !== draft) editor.setContent(draft)
      }))
    }
    load().catch(() => { if (active) setFailed(true) })
    return () => {
      active = false
      if (vote) vote.hidden = true
      instance.current?.destroy()
      instance.current = null
    }
  }, [server, site, pageKey, userId, pageTitle, attempt, voteButton, canManage])

  useEffect(() => { instance.current?.setDarkMode(dark) }, [dark])

  return <section className="wiki-comments" aria-label={article ? '文档评论' : pageTitle}>
    {!listReady && !failed && (article
      ? <progress className="library-progress" aria-label="正在加载评论" />
      : <GuestbookSkeleton />)}
    <div ref={root} />
    {ui && createPortal(
      <button type="button" className="roll-name" title="随机换个昵称" aria-label="随机换个昵称"
        onClick={() => rollName(ui.$name)}><span aria-hidden="true">🎲</span></button>,
      ui.$header,
    )}
    {canManage && action && <CommentDialog action={action} close={() => setAction(undefined)} done={content => {
      setAction(undefined)
      if (action.deleting) instance.current?.reload()
      else instance.current?.ctx.getData().updateComment({ ...action.comment, content })
    }} />}
    <p role="alert" className="notice" hidden={!failed}>
      评论暂时无法加载。 <button className="btn" onClick={() => {
        setFailed(false)
        setListReady(false)
        setAttempt(n => n + 1)
      }}>重试</button>
    </p>
  </section>
}
