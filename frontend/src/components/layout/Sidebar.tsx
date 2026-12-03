import { NavLink } from 'react-router';
import type { MenuNode } from '../../api/types';
import { useAppSelector } from '../../app/hooks';
import { selectMenus } from '../../features/auth/authSlice';

function MenuLabel({ node }: { node: MenuNode }) {
  if (node.path) {
    // end: 하위 경로(/me/password)에서 상위 링크(/me)까지 현재 페이지로 표시하지 않는다.
    return (
      <NavLink to={node.path} end className="sidebar__link">
        {node.name}
      </NavLink>
    );
  }
  return <span className="sidebar__group">{node.name}</span>;
}

/** 서버가 준 2단계 메뉴(상위·하위)를 서버 순서 그대로 표시한다(U3·K8). */
export function Sidebar() {
  const menus = useAppSelector(selectMenus);

  return (
    <nav className="sidebar" aria-label="주 메뉴">
      <ul className="sidebar__list">
        {menus.map((top) => (
          <li key={top.key} className="sidebar__item">
            <MenuLabel node={top} />
            {top.children.length > 0 && (
              <ul className="sidebar__sublist">
                {top.children.map((child) => (
                  <li key={child.key} className="sidebar__subitem">
                    <MenuLabel node={child} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
