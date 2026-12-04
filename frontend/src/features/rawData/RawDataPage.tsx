import { useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { RawKind } from '../../api/types';
import { TabList, TabPanel } from '../../components/Tabs';
import { useRawDataFilesQuery } from './rawDataApi';
import { INITIAL_TAB_STATE, RAW_KINDS, type RawTabState } from './rawDataConditions';
import { RAW_DATA_MESSAGES, RAW_KIND_LABELS, resolveRawKind } from './rawDataLabels';
import { RawFilePanel } from './RawFilePanel';

/**
 * 별도 데이터 관리(S8, `/admin/raw-data`): 원본 CSV 세 파일(master·measurements·collections)을 파일 탭으로 골라
 * 파일 정보·적재 기록과 함께 행을 조회한다. 조회만 있고 원본 등록·수정·삭제 컨트롤은 없다.
 * 선택한 탭은 URL 쿼리 `file`에 남기고, 탭마다 적용한 조건·쪽·쪽 크기는 이 화면을 떠나기 전까지 유지한다.
 */
export function RawDataPage() {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const [params, setParams] = useSearchParams();
  const active = resolveRawKind(params.get('file'));
  const [tabStates, setTabStates] = useState<Partial<Record<RawKind, RawTabState>>>({});
  const files = useRawDataFilesQuery(undefined, { refetchOnMountOrArgChange: true });

  function selectTab(kind: RawKind) {
    if (kind === active && params.get('file') === kind) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('file', kind);
        return next;
      },
      { replace: true },
    );
  }

  return (
    <section className="page page--dashboard page--raw-data" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{RAW_DATA_MESSAGES.title}</h1>
      </div>
      <p className="tab-panel__description">{RAW_DATA_MESSAGES.intro}</p>
      <TabList
        idPrefix={idPrefix}
        label={RAW_DATA_MESSAGES.tabsLabel}
        tabs={RAW_KINDS}
        labels={RAW_KIND_LABELS}
        active={active}
        onSelect={selectTab}
      />
      <TabPanel idPrefix={idPrefix} tab={active}>
        <RawFilePanel
          key={active}
          kind={active}
          files={files}
          state={tabStates[active] ?? INITIAL_TAB_STATE}
          onChange={(next) => setTabStates((current) => ({ ...current, [active]: next }))}
        />
      </TabPanel>
    </section>
  );
}
