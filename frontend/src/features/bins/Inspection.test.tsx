import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { INSPECTION_REQUESTS_PATH } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockUser } from '../../mocks/fixtures';
import { apiUrl, binsCallKey } from '../../mocks/handlers';
import { mockInspectionSeeds } from '../../mocks/inspectionData';
import { server } from '../../mocks/server';
import {
  binsCalls,
  binTableRows,
  definitionEntries,
  inspectionBodies,
  listRegion,
  openBinDetail,
  openBinList,
  overridePermissions,
  relaxBinsAsyncTimeout,
  SEED_HISTORY_BIN,
  SEED_OPEN_BIN,
  tab,
  visibleText,
  withMenuActions,
} from '../../test/bins';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import { fieldErrorOf, waitForPath } from '../../test/renderApp';

relaxBinsAsyncTimeout();

/** 처리 중 요청도, mock-user01의 지난 요청도 없는 PZ001 수거함 */
const FREE_BIN = 'B001';
const CREATED = '점검 요청을 등록했습니다.';
const OPEN_NOTICE = '이 수거함에는 처리 중인 점검 요청이 있어 새 요청을 받을 수 없습니다.';
const RETRY = '점검 요청을 등록하지 못했습니다. 잠시 후 다시 시도해 주세요.';
/** 코드 포인트 1개·UTF-16 2자리인 글자 */
const ASTRAL = '😀';

function inspectionCard() {
  return screen.getByRole('region', { name: '점검 요청' });
}

function reasonInput(): HTMLTextAreaElement {
  return within(inspectionCard()).getByRole('textbox', { name: /요청 사유/ });
}

function submitButton() {
  return within(inspectionCard()).getByRole('button', { name: '점검 요청' });
}

/** '내 점검 요청' 항목: [상태 라벨, [용어, 값]...] */
function myRequestItems(): { status: string; entries: [string, string][] }[] {
  const section = within(inspectionCard()).getByRole('region', { name: '내 점검 요청' });
  return Array.from(section.querySelectorAll('li'), (item) => ({
    status: visibleText(item.querySelector('.request-status')),
    entries: definitionEntries(item),
  }));
}

async function openFreeBin() {
  const app = await openBinDetail(`/bins/${FREE_BIN}`, mockUser);
  await within(
    await screen.findByRole('region', { name: '점검 요청' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
  ).findByRole('textbox', { name: /요청 사유/ });
  return app;
}

describe('점검 요청(AC-8)', () => {
  it('(①) 빈 사유와 501자(코드 포인트) 사유는 입력란 오류이고 등록 API를 부르지 않는다', async () => {
    const { user } = await openFreeBin();

    await user.click(submitButton());
    expect(reasonInput()).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(reasonInput())).toHaveTextContent('요청 사유를 입력해 주세요.');
    expect(reasonInput()).toHaveFocus();

    // 공백뿐인 사유도 빈 값이다.
    fireEvent.change(reasonInput(), { target: { value: '   ' } });
    await user.click(submitButton());
    expect(fieldErrorOf(reasonInput())).toHaveTextContent('요청 사유를 입력해 주세요.');

    // UTF-16으로는 1002자리지만 코드 포인트로 501자
    fireEvent.change(reasonInput(), { target: { value: ASTRAL.repeat(501) } });
    expect(within(inspectionCard()).getByText('501/500')).toBeInTheDocument();
    await user.click(submitButton());
    expect(fieldErrorOf(reasonInput())).toHaveTextContent('요청 사유는 500자 이하로 입력해 주세요.');

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(binsCalls('user').inspection).toBe(0);
    expect(inspectionBodies()).toEqual([]);

    // 코드 포인트 500자(UTF-16 1000자리)는 통과한다.
    fireEvent.change(reasonInput(), { target: { value: ASTRAL.repeat(500) } });
    expect(within(inspectionCard()).getByText('500/500')).toBeInTheDocument();
    await user.click(submitButton());
    expect(await within(inspectionCard()).findByText(CREATED)).toHaveAttribute('role', 'status');
    expect(inspectionBodies()).toEqual([{ bin_id: FREE_BIN, reason: ASTRAL.repeat(500) }]);
  });

  it('(②) 정상 사유를 등록하면 공백을 뺀 본문을 보내고, 접수 항목과 처리 중 안내가 보이며, 목록 행에 "처리 중"이 보인다', async () => {
    const { user, router } = await openBinList('/bins', mockUser);
    await user.click(tab('전체'));
    await user.click(await within(listRegion()).findByRole('link', { name: new RegExp(FREE_BIN) }));
    await waitForPath(router, `/bins/${FREE_BIN}`);
    await within(
      await screen.findByRole('region', { name: '점검 요청' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).findByRole('textbox', { name: /요청 사유/ });
    expect(within(inspectionCard()).getByText('등록한 점검 요청이 없습니다.')).toBeInTheDocument();
    const detailCallsBefore = binsCalls('user').detail;

    await user.type(reasonInput(), '  투입구 주변이 넘쳐 있습니다.  ');
    await user.click(submitButton());

    expect(await within(inspectionCard()).findByText(CREATED)).toHaveAttribute('role', 'status');
    expect(inspectionBodies()).toEqual([{ bin_id: FREE_BIN, reason: '투입구 주변이 넘쳐 있습니다.' }]);
    // 상세를 다시 불러와 맨 위에 '접수' 항목이 생기고 폼 대신 처리 중 안내가 보인다.
    await waitFor(() => expect(within(inspectionCard()).getByText(OPEN_NOTICE)).toBeInTheDocument());
    expect(binsCalls('user').detail).toBeGreaterThan(detailCallsBefore);
    expect(within(inspectionCard()).queryByRole('textbox')).not.toBeInTheDocument();
    const items = myRequestItems();
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('접수');
    expect(items[0].entries).toEqual([
      ['등록 시각', expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)],
      ['요청 사유', '투입구 주변이 넘쳐 있습니다.'],
    ]);
    expect(within(inspectionCard()).getByText(CREATED)).toBeInTheDocument();

    // 목록으로 돌아가면 그 행에 '처리 중'
    await user.click(screen.getByRole('link', { name: '목록으로' }));
    await waitForPath(router, '/bins');
    await waitFor(() => {
      const row = binTableRows().find((cells) => cells[0].endsWith(FREE_BIN));
      expect(row?.[9]).toBe('처리 중');
    });
  });

  it('(③) PZ001 시드 처리 중 요청 수거함은 폼 없이 처리 중 안내만 보인다', async () => {
    await openBinDetail(`/bins/${SEED_OPEN_BIN}`, mockUser);

    expect(
      await within(
        await screen.findByRole('region', { name: '점검 요청' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
      ).findByText(OPEN_NOTICE),
    ).toBeInTheDocument();
    expect(within(inspectionCard()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(inspectionCard()).queryByRole('button', { name: '점검 요청' })).not.toBeInTheDocument();
    // 다른 사용자의 요청은 '내 점검 요청'에 보이지 않는다.
    expect(within(inspectionCard()).getByText('등록한 점검 요청이 없습니다.')).toBeInTheDocument();
    const seed = mockInspectionSeeds.find((request) => request.bin_id === SEED_OPEN_BIN);
    expect(seed?.status).toBe('reviewing');
    expect(screen.queryByText(seed?.reason ?? '')).not.toBeInTheDocument();
  });

  it('(④) 409는 서버 문구를 role=alert로 보이고 사유를 유지하며 상세를 다시 불러온다', async () => {
    const message = '이 수거함에는 처리 중인 점검 요청이 있습니다.';
    server.use(
      http.post(apiUrl(INSPECTION_REQUESTS_PATH), async ({ request }) => {
        mockDb.recordCall(binsCallKey('user', 'inspection-requests'), await request.clone().json());
        return HttpResponse.json({ code: 'INSPECTION_REQUEST_OPEN', message }, { status: 409 });
      }),
    );
    const { user } = await openFreeBin();
    const detailCallsBefore = binsCalls('user').detail;

    await user.type(reasonInput(), '센서 값을 확인해 주세요.');
    await user.click(submitButton());

    expect(await within(inspectionCard()).findByRole('alert')).toHaveTextContent(message);
    await waitFor(() => expect(binsCalls('user').detail).toBeGreaterThan(detailCallsBefore));
    expect(reasonInput()).toHaveValue('센서 값을 확인해 주세요.');
    expect(within(inspectionCard()).queryByText(CREATED)).not.toBeInTheDocument();
    expect(inspectionBodies()).toEqual([{ bin_id: FREE_BIN, reason: '센서 값을 확인해 주세요.' }]);
  });

  it('(S4 권고) 제출 중에는 점검 요청 버튼이 잠겨 다시 눌러도 요청이 한 번만 가고, 응답 뒤 결과를 보인다', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posts = 0;
    server.use(
      http.post(apiUrl(INSPECTION_REQUESTS_PATH), async ({ request }) => {
        posts += 1;
        mockDb.recordCall(binsCallKey('user', 'inspection-requests'), await request.clone().json());
        await gate;
        return HttpResponse.json(
          { code: 'INSPECTION_REQUEST_OPEN', message: '이 수거함에는 처리 중인 점검 요청이 있습니다.' },
          { status: 409 },
        );
      }),
    );
    const { user } = await openFreeBin();
    await user.type(reasonInput(), '센서 값을 확인해 주세요.');
    expect(submitButton()).toBeEnabled();

    await user.click(submitButton());

    await waitFor(() => expect(submitButton()).toBeDisabled());
    expect(posts).toBe(1);
    await user.click(submitButton());
    fireEvent.submit(submitButton().closest('form')!);
    expect(posts).toBe(1);

    release();

    expect(await within(inspectionCard()).findByRole('alert')).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
    expect(posts).toBe(1);
    expect(inspectionBodies()).toHaveLength(1);
  });

  it('(④) 409 뒤 다시 불러온 상세가 처리 중이면 폼 대신 안내와 작성한 사유를 보인다', async () => {
    const message = '이 수거함에는 처리 중인 점검 요청이 있습니다.';
    server.use(
      http.post(apiUrl(INSPECTION_REQUESTS_PATH), async ({ request }) => {
        mockDb.recordCall(binsCallKey('user', 'inspection-requests'), await request.clone().json());
        // 다른 탭·사용자가 먼저 등록한 상황
        mockDb.createInspectionRequest('mock-user-0901', FREE_BIN, '먼저 등록된 요청');
        return HttpResponse.json({ code: 'INSPECTION_REQUEST_OPEN', message }, { status: 409 });
      }),
    );
    const { user } = await openFreeBin();

    await user.type(reasonInput(), '센서 값을 확인해 주세요.');
    await user.click(submitButton());

    expect(await within(inspectionCard()).findByRole('alert')).toHaveTextContent(message);
    await waitFor(() => expect(within(inspectionCard()).getByText(OPEN_NOTICE)).toBeInTheDocument());
    expect(within(inspectionCard()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(inspectionCard()).getByText('센서 값을 확인해 주세요.')).toBeInTheDocument();
  });

  it.each([
    ['500', () => HttpResponse.json({ code: 'INTERNAL_ERROR', message: '내부 오류', trace_id: 't-9' }, { status: 500 })],
    ['네트워크 오류', () => HttpResponse.error()],
  ])('(④) %s는 재시도 안내를 보이고 사유를 유지한다', async (_label, failure) => {
    server.use(
      http.post(apiUrl(INSPECTION_REQUESTS_PATH), async ({ request }) => {
        mockDb.recordCall(binsCallKey('user', 'inspection-requests'), await request.clone().json());
        return failure();
      }),
    );
    const { user } = await openFreeBin();

    await user.type(reasonInput(), '수거함 문이 열려 있습니다.');
    await user.click(submitButton());

    expect(await within(inspectionCard()).findByRole('alert')).toHaveTextContent(RETRY);
    expect(reasonInput()).toHaveValue('수거함 문이 열려 있습니다.');
    expect(submitButton()).toBeEnabled();
    expect(within(inspectionCard()).queryByText(CREATED)).not.toBeInTheDocument();
  });

  it('(④) 서버 400 field: reason은 입력란 오류로 보이고 사유를 유지한다', async () => {
    server.use(
      http.post(apiUrl(INSPECTION_REQUESTS_PATH), () =>
        HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '요청 사유는 500자 이하로 입력해 주세요.', field: 'reason' },
          { status: 400 },
        ),
      ),
    );
    const { user } = await openFreeBin();

    await user.type(reasonInput(), '사유');
    await user.click(submitButton());

    await waitFor(() =>
      expect(fieldErrorOf(reasonInput())).toHaveTextContent('요청 사유는 500자 이하로 입력해 주세요.'),
    );
    expect(reasonInput()).toHaveValue('사유');
  });

  it('(⑤) PZ002 시드 수거함의 내 요청 2건은 최신순으로 상태·처리 결과·처리 사유를 라벨로 보이고 폼도 보인다', async () => {
    await openBinDetail(`/bins/${SEED_HISTORY_BIN}`, mockUser);
    await within(
      await screen.findByRole('region', { name: '점검 요청' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).findByRole('textbox', { name: /요청 사유/ });

    const seeds = mockInspectionSeeds
      .filter((request) => request.bin_id === SEED_HISTORY_BIN && request.owner_id === mockUser.user.id)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    expect(seeds.map((request) => request.status)).toEqual(['on_hold', 'done']);
    expect(myRequestItems()).toEqual([
      {
        status: '보류',
        entries: [
          ['등록 시각', seeds[0].created_at],
          ['요청 사유', seeds[0].reason],
          ['처리 결과', '보류 중'],
          ['처리 사유', seeds[0].result_reason],
          ['처리 시각', seeds[0].processed_at],
        ],
      },
      {
        status: '완료',
        entries: [
          ['등록 시각', seeds[1].created_at],
          ['요청 사유', seeds[1].reason],
          ['처리 결과', '수거 필요'],
          ['처리 사유', seeds[1].result_reason],
          ['처리 시각', seeds[1].processed_at],
        ],
      },
    ]);
    expect(submitButton()).toBeEnabled();
    expect(within(inspectionCard()).queryByText(OPEN_NOTICE)).not.toBeInTheDocument();
  });

  it('(⑥) 권한 응답에서 bins의 create를 빼면 폼이 보이지 않는다', async () => {
    overridePermissions((menus) => withMenuActions(menus, '/bins', ['read']));
    await openBinDetail(`/bins/${SEED_HISTORY_BIN}`, mockUser);

    const card = await screen.findByRole('region', { name: '점검 요청' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    // 내 요청 목록은 그대로 보인다.
    expect(await within(card).findByRole('region', { name: '내 점검 요청' })).toBeInTheDocument();
    expect(myRequestItems()).toHaveLength(2);
    expect(within(card).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: '점검 요청' })).not.toBeInTheDocument();
  });
});
