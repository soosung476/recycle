/** 회원 이력 표의 표시 규칙(S5 R-11) */
import type { MemberHistoryItem } from '../../api/types';
import { labelOf, ROLE_LABELS } from '../account/accountLabels';
import { NO_VALUE } from '../dashboard/format';
import { MEMBER_FIELD_LABELS } from './memberLabels';
import { MEMBERS_MESSAGES } from './membersMessages';

/** 이력 한 페이지 행 수(고정) */
export const MEMBER_HISTORY_PAGE_SIZE = 10;

/** 작업자: '표시 이름(아이디)'. 콘솔 시드 등 작업자가 없으면 '시스템' */
export function historyActorLabel(item: Pick<MemberHistoryItem, 'changed_by_login_id' | 'changed_by_display_name'>): string {
  if (item.changed_by_login_id === null) return MEMBERS_MESSAGES.systemActor;
  return `${item.changed_by_display_name ?? item.changed_by_login_id}(${item.changed_by_login_id})`;
}

function zoneNamesOf(zoneIds: readonly string[], names: ReadonlyMap<string, string>): string {
  return zoneIds.map((zoneId) => names.get(zoneId) ?? zoneId).join(', ');
}

/**
 * 이력 내용: 역할 변경은 '역할: 이전 → 새', 담당 구역 배정은 '추가: …', '해제: …',
 * 그 밖에는 바뀐 항목 이름(값은 보이지 않는다). 없으면 '—'
 */
export function historyDetail(item: MemberHistoryItem, zoneNames: ReadonlyMap<string, string>): string {
  if (item.action === 'change_role' && item.previous_role && item.new_role) {
    return `역할: ${labelOf(ROLE_LABELS, item.previous_role)} → ${labelOf(ROLE_LABELS, item.new_role)}`;
  }
  const zoneParts: string[] = [];
  if (item.added_zone_ids.length > 0) zoneParts.push(`추가: ${zoneNamesOf(item.added_zone_ids, zoneNames)}`);
  if (item.removed_zone_ids.length > 0) zoneParts.push(`해제: ${zoneNamesOf(item.removed_zone_ids, zoneNames)}`);
  if (zoneParts.length > 0) return zoneParts.join(' / ');
  if (item.changed_fields.length > 0) {
    return item.changed_fields.map((field) => labelOf(MEMBER_FIELD_LABELS, field)).join(', ');
  }
  return NO_VALUE;
}
