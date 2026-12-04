import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import {
  binTableRows,
  definitionEntries,
  inspectionBodies,
  openBinDetail,
  openBinList,
  tab,
  visibleText,
} from '../../test/bins';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  accountText,
  LONG_TEST_TIMEOUT_MS,
  openRequestDetail,
  openRequestList,
  relaxRequestsAsyncTimeout,
  requestTableRows,
  statusCard,
} from '../../test/requests';

relaxRequestsAsyncTimeout();

/** mock-user01 담당 구역(PZ001)에 있고 시드 요청이 없는 수거함 */
const BIN = 'B001';

function inspectionCard() {
  return screen.getByRole('region', { name: '점검 요청' });
}

describe('관리자 상태 변경과 사용자 점검 요청이 같은 목 저장소를 쓴다(AC-8)', () => {
  it(
    '관리자가 검토 중 요청을 완료로 바꾸면 사용자 상세·목록에 반영되고 새 요청을 등록할 수 있으며, 새 요청은 관리자 목록 첫 행에 "접수"로 보인다',
    async () => {
      // mock-user01이 B001에 요청했고 다른 관리자가 검토 중으로 바꿔 둔 상태
      const created = mockDb.createInspectionRequest(mockUser.user.id, BIN, '투입구 주변이 넘쳐 있습니다.');
      mockDb.changeInspectionStatus(created.request_id, mockAdmin.user.id, {
        status: 'reviewing',
        result: null,
        result_reason: null,
      });

      // 1) 관리자: 완료로 바꾼다.
      const admin = await openRequestDetail(mockSuperAdmin, created.request_id);
      await admin.user.selectOptions(within(statusCard()).getByLabelText('바꿀 상태'), 'done');
      await admin.user.selectOptions(within(statusCard()).getByLabelText('처리 결과'), 'collection_needed');
      await admin.user.type(within(statusCard()).getByRole('textbox', { name: /처리 사유/ }), '수거 일정에 넣었습니다.');
      await admin.user.click(within(statusCard()).getByRole('button', { name: '상태 변경' }));
      await admin.user.click(within(statusCard()).getByRole('button', { name: '완료로 변경' }));
      await within(statusCard()).findByText('상태를 바꿨습니다.');
      admin.unmount();

      // 2) 사용자 목록: has_open_request가 false라 '처리 중'이 없다.
      const list = await openBinList('/bins', mockUser);
      await list.user.click(tab('전체'));
      await waitFor(() => {
        const row = binTableRows().find((cells) => cells[0].endsWith(BIN));
        expect(row?.[9]).toBe('—');
      });
      // 시드 처리 중 요청(B002)은 그대로 '처리 중'이다.
      expect(binTableRows().find((cells) => cells[0].endsWith('B002'))?.[9]).toBe('처리 중');
      list.unmount();

      // 3) 사용자 상세: my_requests에 완료·처리 결과가 보이고 새 요청을 등록할 수 있다(201).
      const user = await openBinDetail(`/bins/${BIN}`, mockUser);
      const card = await screen.findByRole('region', { name: '점검 요청' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
      const myRequests = await within(card).findByRole('region', { name: '내 점검 요청' });
      const item = myRequests.querySelector('li');
      expect(visibleText(item?.querySelector('.request-status') ?? null)).toBe('완료');
      const entries = definitionEntries(item as HTMLElement);
      expect(entries).toContainEqual(['처리 결과', '수거 필요']);
      expect(entries).toContainEqual(['처리 사유', '수거 일정에 넣었습니다.']);
      expect(entries.find(([term]) => term === '처리 시각')?.[1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

      await user.user.type(within(inspectionCard()).getByRole('textbox', { name: /요청 사유/ }), '또 넘칩니다.');
      await user.user.click(within(inspectionCard()).getByRole('button', { name: '점검 요청' }));
      expect(await within(inspectionCard()).findByText('점검 요청을 등록했습니다.')).toBeInTheDocument();
      expect(inspectionBodies()).toEqual([{ bin_id: BIN, reason: '또 넘칩니다.' }]);
      user.unmount();

      // 4) 관리자 목록: 사용자가 새로 등록한 요청이 첫 행에 '접수'로 보인다.
      await openRequestList(mockSuperAdmin);
      const first = requestTableRows()[0];
      expect(first[1]).toBe(`금촌2동 행정복지센터 실습 1호 ${BIN}`);
      expect(first[3]).toBe(accountText(mockUser));
      expect(first[4]).toBe('접수');
      // 그 다음 행은 방금 완료한 요청이다.
      expect(requestTableRows()[1].slice(4, 7)).toEqual(['완료', '수거 필요', accountText(mockSuperAdmin)]);
    },
    LONG_TEST_TIMEOUT_MS,
  );
});
