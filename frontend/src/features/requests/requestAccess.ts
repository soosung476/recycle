import { useAppSelector } from '../../app/hooks';
import { ADMIN_REQUESTS_PATH, findMenuByPath } from '../../routes/paths';
import { selectMenus } from '../auth/authSlice';

/** 요청자의 조치 요청 관리 메뉴 실행권(권한 응답의 admin_requests actions) */
export interface RequestMenuActions {
  read: boolean;
  status: boolean;
}

/** 권한 메뉴에서 조치 요청 관리 메뉴의 실행권을 읽는다(G7: 403이면 baseQuery가 권한을 다시 받아 바뀐다). */
export function useRequestMenuActions(): RequestMenuActions {
  const menus = useAppSelector(selectMenus);
  const actions = findMenuByPath(menus, ADMIN_REQUESTS_PATH)?.actions ?? [];
  return { read: actions.includes('read'), status: actions.includes('status') };
}
