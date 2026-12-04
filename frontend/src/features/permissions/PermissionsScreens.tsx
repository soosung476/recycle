import { lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router';
import { ScreenLoading } from '../../components/ScreenLoading';
import { ForbiddenPage } from '../../pages/ForbiddenPage';
import { usePermissionAccess } from './permissionAccess';
import { PERMISSIONS_MESSAGES } from './permissionLabels';

/** 권한·메뉴 관리 화면은 관리자만 쓰므로 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다. */
const PermissionsPage = lazy(() =>
  import('./PermissionsPage').then((module) => ({ default: module.PermissionsPage })),
);

/**
 * 권한·메뉴 관리 라우트(`/admin/permissions`). 접근은 기존 메뉴 판정(MenuRoute)과 같되,
 * 최고관리자는 이 메뉴(또는 상위 '시스템')가 꺼져 있거나 내 메뉴에 없어도 `?tab=menus`로 메뉴 설정을 열 수 있다(R-3).
 * 다른 역할·다른 탭은 메뉴가 없으면 403이다.
 */
export function PermissionsRoute() {
  const access = usePermissionAccess();
  const [params] = useSearchParams();
  const menuSettingsOnly = access.superAdmin && params.get('tab') === 'menus';
  if (!access.hasMenu && !menuSettingsOnly) return <ForbiddenPage />;
  return (
    <Suspense fallback={<ScreenLoading title={PERMISSIONS_MESSAGES.title} label={PERMISSIONS_MESSAGES.loading} />}>
      <PermissionsPage />
    </Suspense>
  );
}
