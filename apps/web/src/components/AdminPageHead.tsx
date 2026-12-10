import { NavLink } from 'react-router';

import { childrenListPath } from '../utils/admin';
import adminStyles from '../styles/admin.module.css';

/**
 * 管理画面の見出しと「お子さま／コーチ」の切り替え。ページの移動なのでタブ（tablist）ではなくリンクで並べる。
 * お子さまの一覧へは、前に見ていた条件・ページのまま戻す。
 */
export function AdminPageHead({ title, description }: { title: string; description: string }) {
  return (
    <div className={adminStyles.pageHead}>
      <p className={adminStyles.adminEyebrow}>管理者</p>
      <h1>{title}</h1>
      <p>{description}</p>
      <nav className={adminStyles.tabs} aria-label="管理画面">
        <NavLink to={childrenListPath()} end className={({ isActive }) => (isActive ? adminStyles.tabActive : undefined)}>
          お子さま
        </NavLink>
        <NavLink to="/admin/coaches" className={({ isActive }) => (isActive ? adminStyles.tabActive : undefined)}>
          コーチ
        </NavLink>
      </nav>
    </div>
  );
}
