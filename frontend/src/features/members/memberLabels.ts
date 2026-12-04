/**
 * 회원 이력 라벨(S5): 작업 종류 13개와 바뀐 항목 7개. 역할·상태·등록 경로 라벨은 계정 화면(S2)의
 * accountLabels.ts를 쓰고, 계약 밖 값은 원래 값을 그대로 보인다(labelOf).
 */
import type { MemberChangedField, MemberHistoryAction } from '../../api/types';

export const MEMBER_ACTION_LABELS: Record<MemberHistoryAction, string> = {
  signup: '직접 가입',
  create_super_admin: '최고관리자 생성',
  update_profile: '내 정보 수정',
  change_password: '비밀번호 변경',
  change_temporary_password: '임시 비밀번호 변경',
  admin_create: '관리자 등록',
  admin_update_profile: '관리자 정보 수정',
  activate: '활성화',
  deactivate: '비활성화',
  change_role: '역할 변경',
  delete: '삭제',
  issue_temporary_password: '임시 비밀번호 발급',
  assign_zones: '담당 구역 배정',
};

export const MEMBER_FIELD_LABELS: Record<MemberChangedField, string> = {
  display_name: '표시 이름',
  email: '이메일',
  phone: '휴대전화',
  status: '상태',
  role: '역할',
  password: '비밀번호',
  zones: '담당 구역',
};
