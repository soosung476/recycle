import type { DashboardResultFile } from '../../api/types';
import { formatPeriodRange, NO_VALUE } from './format';

const RESULT_TYPE_LABELS: Record<string, string> = {
  bin_latest: '최신 상태',
  bin_hourly: '시간대 집계',
};

/** 기준 정보 항목 '기준 기간'(시작 ~ 종료, 종료 시각 제외). 대시보드·수거함 목록·상세 공용 */
export function PeriodMetaItem({ periodStart, periodEnd }: { periodStart: string; periodEnd?: string | null }) {
  return (
    <div className="dashboard-meta__item">
      <dt>기준 기간</dt>
      <dd>
        {formatPeriodRange(periodStart, periodEnd)}{' '}
        <span className="dashboard-meta__note">(KST, 종료 시각 제외)</span>
      </dd>
    </div>
  );
}

/** 기준 정보 항목 '결과 업로드 시각': 결과 파일별 이름과 업로드 시각. 없으면 '—' */
export function UploadMetaItem({ files }: { files: readonly DashboardResultFile[] }) {
  return (
    <div className="dashboard-meta__item">
      <dt>결과 업로드 시각</dt>
      <dd>
        {files.length === 0
          ? NO_VALUE
          : files.map((file) => (
              <span key={file.result_type} className="dashboard-meta__file">
                {RESULT_TYPE_LABELS[file.result_type] ?? file.result_type}({file.file_name}){' '}
                {file.uploaded_at}
              </span>
            ))}
      </dd>
    </div>
  );
}
