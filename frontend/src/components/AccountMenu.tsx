import { NavLink, useLocation } from 'react-router'
import { LuHouse, LuEraser, LuFileText, LuLogOut, LuSettings, LuShieldCheck, LuUserRound, LuUserRoundPen, LuUsers } from 'react-icons/lu'
import type { Session } from '../api/wiki'

export default function AccountMenu({ session, onDocuments, onSecurity, onLogout }: {
  session: Session; onDocuments: () => void; onSecurity: () => void; onLogout: () => void
}) {
  const { pathname, search, hash, state } = useLocation()
  const displayName = session.nickname?.trim() || session.username
  // 在管理页之间切换时，保留最初进入管理页的知识库位置。
  const returnState = pathname.startsWith('/admin/') || pathname === '/account/profile' ? state : { from: pathname + search + hash, returnState: state }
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
      <NavLink to="/account/profile" state={returnState}><LuUserRoundPen />个人资料</NavLink>
      {session.admin && <>
        <hr />
        <NavLink to="/admin/users" state={returnState}><LuUsers />用户管理</NavLink>
        <NavLink to="/admin/settings" state={returnState}><LuSettings />站点设置</NavLink>
        <button onClick={onDocuments}><LuFileText />文档设置</button>
        <NavLink to="/admin/cleanup" state={returnState}><LuEraser />资源清理</NavLink>
      </>}
      <hr />
      <button onClick={onSecurity}><LuShieldCheck />账户安全</button>
      <button className="danger" onClick={onLogout}><LuLogOut />退出登录</button>
    </div>
  </>
}
