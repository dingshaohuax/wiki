import { Link, NavLink, useLocation } from 'react-router'
import { LuArrowLeft, LuDatabase, LuEraser, LuFileText, LuSettings, LuShieldCheck, LuUserRoundPen, LuUsers } from 'react-icons/lu'
import './settings-nav.css'

export default function SettingsNav() {
  const { pathname, state } = useLocation()
  const personal = pathname.startsWith('/account/')
  return <>
    <Link className="back-link" to={state?.from ?? '/'} state={state?.returnState}><LuArrowLeft />返回知识库</Link>
    {personal ? <nav className="settings-nav" aria-label="个人设置">
      <NavLink to="/account/profile" state={state}><LuUserRoundPen />基本资料</NavLink>
      <NavLink to="/account/security" state={state}><LuShieldCheck />账户安全</NavLink>
      <NavLink to="/account/storage" state={state}><LuDatabase />存储空间</NavLink>
    </nav> : <nav className="settings-nav" aria-label="站长设置">
      <NavLink to="/admin/settings" state={state}><LuSettings />站点设置</NavLink>
      <NavLink to="/admin/users" state={state}><LuUsers />用户管理</NavLink>
      <NavLink to="/admin/documents" state={state}><LuFileText />文档设置</NavLink>
      <NavLink to="/admin/cleanup" state={state}><LuEraser />资源清理</NavLink>
    </nav>}
  </>
}
