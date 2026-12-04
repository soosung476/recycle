import { lazy, Suspense } from 'react';
import { ScreenLoading } from '../../components/ScreenLoading';
import { RAW_DATA_MESSAGES } from './rawDataLabels';

/** 별도 데이터 관리 화면은 관리자만 쓰므로 따로 나눠(지연 로딩) 첫 번들을 가볍게 둔다. */
const RawDataPage = lazy(() => import('./RawDataPage').then((module) => ({ default: module.RawDataPage })));

/** 별도 데이터 관리 라우트 화면(`/admin/raw-data`). 접근 판정은 MenuRoute(admin_raw_data read)가 한다. */
export function RawDataScreen() {
  return (
    <Suspense fallback={<ScreenLoading title={RAW_DATA_MESSAGES.title} label={RAW_DATA_MESSAGES.loading} />}>
      <RawDataPage />
    </Suspense>
  );
}
