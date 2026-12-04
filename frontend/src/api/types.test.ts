/**
 * types.ts의 수기 헬퍼가 생성 타입(openapi.json)과 어긋나지 않는지 확인한다.
 * expectTypeOf 단언은 `tsc -b`가 검사한다(어긋나면 타입 검사가 실패한다). vitest는 런타임 값만 본다.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { components } from './generated/schema';
import {
  ADMIN_ROLES,
  isAdminRole,
  type AdminInspectionRequestItem,
  type AdminMemberItem,
  type ApiErrorBody,
  type BinHourlyItem,
  type BinLatestItem,
  type DelegationItem,
  type MemberHistoryItem,
  type PageResponse,
  type PageSize,
  type PermissionHistoryItem,
  type RawBinItem,
  type RawCollectionItem,
  type RawMeasurementItem,
  type Role,
} from './types';

type Schemas = components['schemas'];

describe('API 타입(F4)', () => {
  it('PageResponse<X>는 생성 Page_X_와 같은 타입이다', () => {
    expectTypeOf<Schemas['Page_AdminInspectionRequestItem_']>().toEqualTypeOf<
      PageResponse<AdminInspectionRequestItem>
    >();
    expectTypeOf<Schemas['Page_AdminMemberItem_']>().toEqualTypeOf<PageResponse<AdminMemberItem>>();
    expectTypeOf<Schemas['Page_BinHourlyItem_']>().toEqualTypeOf<PageResponse<BinHourlyItem>>();
    expectTypeOf<Schemas['Page_BinLatestItem_']>().toEqualTypeOf<PageResponse<BinLatestItem>>();
    expectTypeOf<Schemas['Page_DelegationItem_']>().toEqualTypeOf<PageResponse<DelegationItem>>();
    expectTypeOf<Schemas['Page_MemberHistoryItem_']>().toEqualTypeOf<PageResponse<MemberHistoryItem>>();
    expectTypeOf<Schemas['Page_PermissionHistoryItem_']>().toEqualTypeOf<PageResponse<PermissionHistoryItem>>();
    expectTypeOf<Schemas['Page_RawBinItem_']>().toEqualTypeOf<PageResponse<RawBinItem>>();
    expectTypeOf<Schemas['Page_RawCollectionItem_']>().toEqualTypeOf<PageResponse<RawCollectionItem>>();
    expectTypeOf<Schemas['Page_RawMeasurementItem_']>().toEqualTypeOf<PageResponse<RawMeasurementItem>>();
  });

  it('ApiErrorBody는 생성 ErrorResponse를 받는다(409 current만 더한다)', () => {
    expectTypeOf<Schemas['ErrorResponse']>().toExtend<ApiErrorBody>();
    expectTypeOf<Omit<ApiErrorBody, 'current'>>().toEqualTypeOf<Schemas['ErrorResponse']>();
  });

  it('쪽 크기는 수거함 목록 요청이 받는 10·20·50이다', () => {
    expectTypeOf<PageSize>().toEqualTypeOf<10 | 20 | 50>();
  });

  it('관리자 역할은 Role 중 user를 뺀 3개다', () => {
    expectTypeOf<(typeof ADMIN_ROLES)[number]>().toEqualTypeOf<Exclude<Role, 'user'>>();
    expect(ADMIN_ROLES).toEqual(['super_admin', 'mid_admin', 'admin']);
    expect(isAdminRole('admin')).toBe(true);
    expect(isAdminRole('user')).toBe(false);
  });
});
