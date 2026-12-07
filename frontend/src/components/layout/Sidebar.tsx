import { useEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router';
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
  const navRef = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  // 좁은 화면에서는 메뉴가 가로로 넘치는 한 줄이 되므로, 현재 메뉴가 보이도록 가운데로 옮긴다(넓은 화면은 넘치지 않아 그대로).
  useEffect(() => {
    const nav = navRef.current;
    const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !current || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
  }, [pathname, menus]);

  return (
    <nav ref={navRef} className="sidebar" aria-label="주 메뉴">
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
