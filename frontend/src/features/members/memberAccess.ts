import type { MenuAction } from '../../api/types';
import { useAppSelector } from '../../app/hooks';
import { ADMIN_MEMBERS_PATH, findMenuByPath } from '../../routes/paths';
import { selectMenus } from '../auth/authSlice';

/** 요청자의 회원 관리 메뉴 실행권(권한 응답의 admin_members actions) */
export interface MemberMenuActions {
  read: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
  status: boolean;
}

function has(actions: readonly MenuAction[], action: MenuAction): boolean {
  return actions.includes(action);
}

/** 권한 메뉴에서 회원 관리 메뉴의 실행권을 읽는다(G7: 403이면 baseQuery가 권한을 다시 받아 바뀐다). */
export function useMemberMenuActions(): MemberMenuActions {
  const menus = useAppSelector(selectMenus);
  const actions = findMenuByPath(menus, ADMIN_MEMBERS_PATH)?.actions ?? [];
  return {
    read: has(actions, 'read'),
    create: has(actions, 'create'),
    update: has(actions, 'update'),
    delete: has(actions, 'delete'),
    status: has(actions, 'status'),
  };
}
