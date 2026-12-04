import { api } from '../../api/api';
import { ADMIN_MEMBER_PATHS, ADMIN_ZONES_PATH } from '../../api/config';
import type {
  AccountStatus,
  AdminCreateMemberRequest,
  AdminMemberDetail,
  AdminMemberItem,
  AdminMemberSearchRequest,
  AdminUpdateMemberRequest,
  MemberHistoryItem,
  MemberHistoryRequest,
  MemberZonesResponse,
  PageResponse,
  Role,
  TemporaryPasswordResponse,
  ZoneListResponse,
} from '../../api/types';

const MEMBER_LIST_TAG = 'MemberList';
const MEMBER_DETAIL_TAG = 'MemberDetail';
const MEMBER_HISTORY_TAG = 'MemberHistory';
const MEMBER_ZONES_TAG = 'MemberZones';

export type MemberHistoryArgs = MemberHistoryRequest & { memberId: string };

/**
 * 관리자 회원 관리 조회 API(S5). 목록·상세·이력·담당 구역은 태그로 캐시를 나눈다.
 * 조회 조건은 URL 쿼리가 아니라 POST 본문으로 보낸다(F3).
 */
const membersQueryApi = api
  .enhanceEndpoints({
    addTagTypes: [MEMBER_LIST_TAG, MEMBER_DETAIL_TAG, MEMBER_HISTORY_TAG, MEMBER_ZONES_TAG],
  })
  .injectEndpoints({
    endpoints: (build) => ({
      searchMembers: build.query<PageResponse<AdminMemberItem>, AdminMemberSearchRequest>({
        query: (body) => ({ url: ADMIN_MEMBER_PATHS.search, method: 'POST', body }),
        providesTags: [MEMBER_LIST_TAG],
      }),
      memberDetail: build.query<AdminMemberDetail, string>({
        query: (memberId) => ADMIN_MEMBER_PATHS.detail(memberId),
        providesTags: (_result, _error, memberId) => [{ type: MEMBER_DETAIL_TAG, id: memberId }],
      }),
      memberHistory: build.query<PageResponse<MemberHistoryItem>, MemberHistoryArgs>({
        query: ({ memberId, page, size }) => ({
          url: ADMIN_MEMBER_PATHS.history(memberId),
          method: 'POST',
          body: { page, size } satisfies MemberHistoryRequest,
        }),
        providesTags: (_result, _error, { memberId }) => [{ type: MEMBER_HISTORY_TAG, id: memberId }],
      }),
      /** 구역 15개(관리자 3역할, 메뉴 권한 불필요) */
      adminZones: build.query<ZoneListResponse, void>({
        query: () => ADMIN_ZONES_PATH,
      }),
      memberZones: build.query<MemberZonesResponse, string>({
        query: (memberId) => ADMIN_MEMBER_PATHS.zones(memberId),
        providesTags: (_result, _error, memberId) => [{ type: MEMBER_ZONES_TAG, id: memberId }],
      }),
    }),
  });

type DetailQueryLifecycle = {
  dispatch: (action: ReturnType<typeof membersQueryApi.util.updateQueryData>) => unknown;
  queryFulfilled: Promise<{ data: AdminMemberDetail }>;
};

/** 변경 API의 성공 응답(상세)으로 상세 캐시를 바꾼다(다시 부르지 않는다). 실패는 화면이 다룬다. */
async function syncDetail(memberId: string, { dispatch, queryFulfilled }: DetailQueryLifecycle) {
  const result = await queryFulfilled.catch(() => null);
  if (result) {
    dispatch(membersQueryApi.util.updateQueryData('memberDetail', memberId, () => result.data));
  }
}

/** 회원 한 명을 바꾸는 요청의 인자 */
interface MemberChange<T> {
  memberId: string;
  body: T;
}

/**
 * 관리자 회원 관리 변경 API(S5).
 * - 정보 수정·상태·역할: 응답(상세)으로 상세 캐시를 바꾸고 목록·이력(역할은 담당 구역도) 캐시를 무효화한다.
 * - 삭제: 목록과 그 회원 상세 캐시를 무효화한다.
 * - 등록·임시 비밀번호 발급은 비밀번호가 오가므로 화면이 `initiate(arg, { track: false })`로만 부른다
 *   (스토어에 인자·결과를 남기지 않는다). 발급하면 상세(잠금·변경 필요 표시)와 이력을 다시 받는다.
 */
export const membersApi = membersQueryApi.injectEndpoints({
  endpoints: (build) => ({
    createMember: build.mutation<AdminMemberDetail, AdminCreateMemberRequest>({
      query: (body) => ({ url: ADMIN_MEMBER_PATHS.create, method: 'POST', body }),
      invalidatesTags: (result) => (result ? [MEMBER_LIST_TAG] : []),
    }),
    updateMember: build.mutation<AdminMemberDetail, MemberChange<AdminUpdateMemberRequest>>({
      query: ({ memberId, body }) => ({ url: ADMIN_MEMBER_PATHS.detail(memberId), method: 'PATCH', body }),
      invalidatesTags: (result, _error, { memberId }) =>
        result ? [MEMBER_LIST_TAG, { type: MEMBER_HISTORY_TAG, id: memberId }] : [],
      onQueryStarted: ({ memberId }, lifecycle) => syncDetail(memberId, lifecycle),
    }),
    changeMemberStatus: build.mutation<AdminMemberDetail, MemberChange<{ status: AccountStatus }>>({
      query: ({ memberId, body }) => ({ url: ADMIN_MEMBER_PATHS.status(memberId), method: 'PUT', body }),
      invalidatesTags: (result, _error, { memberId }) =>
        result ? [MEMBER_LIST_TAG, { type: MEMBER_HISTORY_TAG, id: memberId }] : [],
      onQueryStarted: ({ memberId }, lifecycle) => syncDetail(memberId, lifecycle),
    }),
    changeMemberRole: build.mutation<AdminMemberDetail, MemberChange<{ role: Role }>>({
      query: ({ memberId, body }) => ({ url: ADMIN_MEMBER_PATHS.role(memberId), method: 'PUT', body }),
      invalidatesTags: (result, _error, { memberId }) =>
        result
          ? [
              MEMBER_LIST_TAG,
              { type: MEMBER_HISTORY_TAG, id: memberId },
              { type: MEMBER_ZONES_TAG, id: memberId },
            ]
          : [],
      onQueryStarted: ({ memberId }, lifecycle) => syncDetail(memberId, lifecycle),
    }),
    deleteMember: build.mutation<void, string>({
      query: (memberId) => ({ url: ADMIN_MEMBER_PATHS.detail(memberId), method: 'DELETE' }),
      transformResponse: () => undefined,
      invalidatesTags: (_result, error, memberId) =>
        error ? [] : [MEMBER_LIST_TAG, { type: MEMBER_DETAIL_TAG, id: memberId }],
    }),
    issueTemporaryPassword: build.mutation<TemporaryPasswordResponse, string>({
      query: (memberId) => ({ url: ADMIN_MEMBER_PATHS.temporaryPassword(memberId), method: 'POST' }),
      invalidatesTags: (result, _error, memberId) =>
        result
          ? [
              { type: MEMBER_DETAIL_TAG, id: memberId },
              { type: MEMBER_HISTORY_TAG, id: memberId },
            ]
          : [],
    }),
    assignMemberZones: build.mutation<MemberZonesResponse, MemberChange<{ zone_ids: string[] }>>({
      query: ({ memberId, body }) => ({ url: ADMIN_MEMBER_PATHS.zones(memberId), method: 'PUT', body }),
      invalidatesTags: (result, _error, { memberId }) =>
        result ? [{ type: MEMBER_HISTORY_TAG, id: memberId }] : [],
      onQueryStarted: async ({ memberId }, { dispatch, queryFulfilled }) => {
        const result = await queryFulfilled.catch(() => null);
        if (result) {
          dispatch(membersQueryApi.util.updateQueryData('memberZones', memberId, () => result.data));
        }
      },
    }),
  }),
});

export const {
  useSearchMembersQuery,
  useMemberDetailQuery,
  useMemberHistoryQuery,
  useAdminZonesQuery,
  useMemberZonesQuery,
  useUpdateMemberMutation,
  useChangeMemberStatusMutation,
  useChangeMemberRoleMutation,
  useDeleteMemberMutation,
  useAssignMemberZonesMutation,
} = membersApi;
