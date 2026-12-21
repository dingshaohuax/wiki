import { Link, NavLink, useLocation } from 'react-router'
import { LuHouse, LuLogOut, LuSettings, LuUserRound, LuUserRoundPen } from 'react-icons/lu'
import type { Session } from '../api/wiki'

export default function AccountMenu({ session, onLogout }: {
  session: Session; onLogout: () => void
}) {
  const { pathname, search, hash, state } = useLocation()
  const displayName = session.nickname?.trim() || session.username
  // 在管理页之间切换时，保留最初进入管理页的知识库位置。
  const personal = pathname.startsWith('/account/')
  const returnState = pathname.startsWith('/admin/') || personal ? state : { from: pathname + search + hash, returnState: state }
  return <>
    <button className="account-avatar" title="用户菜单" aria-label="用户菜单" popoverTarget="account-menu">
      {session.avatar && <img src={session.avatar} key={session.avatar} alt="" referrerPolicy="no-referrer"
        onError={e => { e.currentTarget.hidden = true }} />}
      <LuUserRound aria-hidden="true" />
    </button>
    <div id="account-menu" className="reader-menu" role="group" aria-label="用户菜单" popover="auto"
      onClick={e => { if ((e.target as Element).closest('a, button')) e.currentTarget.hidePopover() }}>
      {displayName && <strong title={displayName}>{displayName}</strong>}
      <NavLink end to={'/' + session.username}><LuHouse />我的主页</NavLink>
      <Link to="/account/profile" state={returnState} aria-current={personal ? 'location' : undefined}>
        <LuUserRoundPen />个人设置
      </Link>
      {session.admin &&
        <Link to="/admin/settings" state={returnState} aria-current={pathname.startsWith('/admin/') ? 'location' : undefined}>
          <LuSettings />站长设置
        </Link>}
      <hr />
      <button className="danger" onClick={onLogout}><LuLogOut />退出登录</button>
    </div>
  </>
}
