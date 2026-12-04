import { lazy, Suspense } from 'react';
import { ScreenLoading } from '../../components/ScreenLoading';
import { MEMBERS_MESSAGES } from './membersMessages';

/** 회원 관리 화면은 관리자만 쓰므로 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다. */
const MemberListPage = lazy(() =>
  import('./MemberListPage').then((module) => ({ default: module.MemberListPage })),
);
const MemberDetailPage = lazy(() =>
  import('./MemberDetailPage').then((module) => ({ default: module.MemberDetailPage })),
);
const MemberCreatePage = lazy(() =>
  import('./MemberCreatePage').then((module) => ({ default: module.MemberCreatePage })),
);

/** 회원 목록 라우트 화면(`/admin/members`) */
export function MemberListScreen() {
  return (
    <Suspense
      fallback={<ScreenLoading title={MEMBERS_MESSAGES.listTitle} label={MEMBERS_MESSAGES.listLoading} />}
    >
      <MemberListPage />
    </Suspense>
  );
}

/** 회원 상세 라우트 화면(`/admin/members/:memberId`) */
export function MemberDetailScreen() {
  return (
    <Suspense
      fallback={<ScreenLoading title={MEMBERS_MESSAGES.detailTitle} label={MEMBERS_MESSAGES.detailLoading} />}
    >
      <MemberDetailPage />
    </Suspense>
  );
}

/** 회원 등록 라우트 화면(`/admin/members/new`) */
export function MemberCreateScreen() {
  return (
    <Suspense
      fallback={<ScreenLoading title={MEMBERS_MESSAGES.createTitle} label={MEMBERS_MESSAGES.createLoading} />}
    >
      <MemberCreatePage />
    </Suspense>
  );
}
