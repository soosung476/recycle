import { useAppSelector } from '../../app/hooks';
import { ADMIN_RESULTS_PATH, findMenuByPath } from '../../routes/paths';
import { selectMenus } from '../auth/authSlice';

/** 요청자의 전처리 결과 관리 메뉴 실행권(권한 응답의 admin_results actions) */
export interface ResultMenuActions {
  read: boolean;
  /** 결과 올리기·묶음 취소·반영 */
  apply: boolean;
  /** 오류 행 CSV 내려받기 */
  download: boolean;
}

/** 권한 메뉴에서 전처리 결과 관리 메뉴의 실행권을 읽는다(G7: 403이면 baseQuery가 권한을 다시 받아 바뀐다). */
export function useResultMenuActions(): ResultMenuActions {
  const menus = useAppSelector(selectMenus);
  const actions = findMenuByPath(menus, ADMIN_RESULTS_PATH)?.actions ?? [];
  return {
    read: actions.includes('read'),
    apply: actions.includes('apply'),
    download: actions.includes('download'),
  };
}
