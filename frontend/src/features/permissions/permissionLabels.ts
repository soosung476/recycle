/**
 * 권한·메뉴 관리 화면(S6-2)의 라벨·문구와 표시 규칙(순수 함수).
 */
import type {
  MenuAction,
  PermissionHistoryItem,
  PermissionHistoryKind,
  PermissionHistoryValue,
  Role,
  Scope,
} from '../../api/types';
import { labelOf, ROLE_LABELS } from '../account/accountLabels';
import { PERMISSIONS_MENU_SETTINGS_URL } from '../../routes/paths';
import { ROLE_LEVELS, ROLE_ORDER } from '../members/memberRules';

/** 기능 7개(표의 열 순서) */
export const ACTION_ORDER: readonly MenuAction[] = ['read', 'create', 'update', 'delete', 'download', 'apply', 'status'];

export const ACTION_LABELS: Record<MenuAction, string> = {
  read: '조회',
  create: '등록',
  update: '수정',
  delete: '삭제',
  download: '다운로드',
  apply: '파일 반영',
  status: '상태 변경',
};

export const ACCESS_LABEL = '메뉴 접근';

export function scopeLabel(scope: Scope | string): string {
  return scope === 'access' ? ACCESS_LABEL : labelOf(ACTION_LABELS, scope);
}

export const HISTORY_KIND_LABELS: Record<PermissionHistoryKind, string> = {
  permission: '권한',
  menu: '메뉴 설정',
  delegation: '위임',
};

export const HISTORY_KIND_ORDER: readonly PermissionHistoryKind[] = ['permission', 'menu', 'delegation'];

export type PermissionTab = 'roles' | 'delegations' | 'history' | 'menus';

export const TAB_LABELS: Record<PermissionTab, string> = {
  roles: '역할별 권한',
  delegations: '위임',
  history: '권한 이력',
  menus: '메뉴 설정',
};

export const PERMISSIONS_MESSAGES = {
  title: '권한·메뉴 관리',
  loading: '권한·메뉴 관리 화면을 불러오는 중입니다',
  menuOptionsFailed: '메뉴 선택지를 불러오지 못했습니다. 새로 고침 후 다시 시도해 주세요.',
  readOnly: '조회 권한만 있습니다. 권한·위임을 바꾸려면 권한·메뉴 관리의 수정 권한이 필요합니다.',
  accessNote: '메뉴 접근을 회수하면 실행권이 남아 있어도 메뉴와 관련 API를 쓸 수 없습니다.',
  chooseRole: '권한을 볼 역할을 고르세요.',
  rolesLoading: '역할 목록을 불러오는 중입니다',
  roleLoading: '역할 권한을 불러오는 중입니다',
  manageable: '관리 가능',
  fixed: '고정',
  inactive: '비활성',
  forbidden: '권한이 없거나 위임 범위 밖입니다. 최신 권한으로 다시 불러왔습니다.',
  concurrent: '다른 요청이 같은 권한을 동시에 바꾸고 있어 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  roleNotFound: '역할이나 메뉴를 찾을 수 없습니다. 다시 조회했습니다.',
  delegationsLoading: '위임 목록을 불러오는 중입니다',
  delegationsEmpty: '조건에 맞는 위임이 없습니다.',
  addDelegation: '위임 추가',
  delegationAdded: '위임을 추가했습니다.',
  delegationActivated: '위임을 유효로 바꿨습니다.',
  delegationDeactivated: '위임을 무효로 바꿨습니다.',
  deactivateNote: '무효로 바꾸면 위임받은 역할은 다음 요청부터 이 범위를 바꿀 수 없습니다. 이미 바꾼 권한은 그대로 남습니다.',
  duplicateDelegation: '이미 같은 위임이 있습니다.',
  delegationForbidden: '권한이 없거나 위임 범위 밖입니다.',
  delegationNotFound: '위임을 찾을 수 없습니다. 다시 조회해 주세요.',
  systemActor: '시스템',
  historyLoading: '권한 이력을 불러오는 중입니다',
  historyEmpty: '조건에 맞는 이력이 없습니다.',
  rangeInvalid: '종료일은 시작일과 같거나 늦어야 합니다.',
  checkConditions: '조회 조건을 확인해 주세요.',
  menusLoading: '메뉴 설정을 불러오는 중입니다',
  menuSaved: '메뉴 설정을 저장했습니다.',
  menuNotFound: '메뉴를 찾을 수 없습니다. 다시 조회했습니다.',
  menuNameRequired: '메뉴 이름을 입력하세요.',
  menuNameTooLong: '메뉴 이름은 50자 이하로 입력하세요.',
  sortOrderInvalid: '순서는 0 이상의 정수로 입력하세요.',
  lockoutWarning: `끄면 사이드바와 권한·메뉴 관리 화면에서 사라집니다. 다시 켜려면 주소창에 ${PERMISSIONS_MENU_SETTINGS_URL}를 여세요.`,
  menuOnlyNotice: '권한·메뉴 관리 메뉴가 꺼져 있거나 없어 메뉴 설정만 보입니다.',
  choose: '선택하세요.',
} as const;

/** 요청자가 위임을 줄 수 있는 '위임받는 역할': 요청자보다 낮고 user가 아님 */
export function granteeOptions(requester: Role): Role[] {
  return ROLE_ORDER.filter((role) => role !== 'user' && ROLE_LEVELS[role] < ROLE_LEVELS[requester]);
}

/** 위임받는 역할보다 낮은 역할(대상 역할 선택지) */
export function targetOptions(grantee: Role): Role[] {
  return ROLE_ORDER.filter((role) => ROLE_LEVELS[role] < ROLE_LEVELS[grantee]);
}

export function roleLabel(role: Role | string): string {
  return labelOf(ROLE_LABELS, role);
}

/** 변경자: '표시 이름(아이디)'. 없으면 '시스템' */
export function actorLabel(loginId: string | null, displayName: string | null): string {
  if (loginId === null) return PERMISSIONS_MESSAGES.systemActor;
  return `${displayName ?? loginId}(${loginId})`;
}

export const NONE = '-';

/** 이력 대상: 권한은 역할 이름, 위임은 '위임받는 역할 → 대상 역할', 메뉴 설정은 '-' */
export function historyTarget(item: PermissionHistoryItem): string {
  if (item.kind === 'menu' || item.role === null) return NONE;
  if (item.kind === 'delegation' && item.target_role !== null) {
    return `${roleLabel(item.role)} → ${roleLabel(item.target_role)}`;
  }
  return roleLabel(item.role);
}

/** 이력 결과: 권한은 부여·회수, 위임은 유효·무효, 메뉴 설정은 '-' */
export function historyResult(item: PermissionHistoryItem): string {
  if (item.granted === null || item.kind === 'menu') return NONE;
  if (item.kind === 'delegation') return item.granted ? '유효' : '무효';
  return item.granted ? '부여' : '회수';
}

const CHANGE_FIELD_LABELS: Record<string, string> = {
  name: '이름',
  sort_order: '순서',
  is_active: '활성',
  granted: '권한',
};

function changeValue(kind: PermissionHistoryKind, field: string, value: PermissionHistoryValue | undefined): string {
  if (value === undefined || value === null) return NONE;
  if (typeof value === 'boolean') {
    if (field === 'is_active') {
      if (kind === 'delegation') return value ? '유효' : '무효';
      return value ? '활성' : '비활성';
    }
    if (field === 'granted') return value ? '부여' : '회수';
    return value ? '예' : '아니요';
  }
  return String(value);
}

function changeLabel(kind: PermissionHistoryKind, field: string): string {
  if (kind === 'delegation' && field === 'is_active') return '유효 여부';
  return CHANGE_FIELD_LABELS[field] ?? field;
}

/**
 * 변경 내용: 바뀐 항목마다 '이름: A → B', '순서: 1 → 2', '활성: 활성 → 비활성'. 위임 생성(before null)은
 * '유효 여부: 유효(생성)'처럼 새 값만 보인다. 없으면 '-'
 */
export function historyChanges(item: PermissionHistoryItem): string {
  const after = item.after ?? {};
  const fields = Object.keys(after);
  if (fields.length === 0) return NONE;
  return fields
    .map((field) => {
      const label = changeLabel(item.kind, field);
      const next = changeValue(item.kind, field, after[field]);
      if (item.before === null) return `${label}: ${next}(생성)`;
      return `${label}: ${changeValue(item.kind, field, item.before[field])} → ${next}`;
    })
    .join(', ');
}
