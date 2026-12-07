import { Link } from 'react-router';
import type { BinListTab, BinRow, BinSort, BinSortKey } from '../../api/types';
import { StatusBadge } from '../../components/StatusBadge';
import { isPlainClick } from '../../lib/plainClick';
import { binDetailPathFor, type Area } from '../../routes/paths';
import { formatExcessPct, formatPercent, NO_VALUE, zoneLabel } from '../dashboard/format';
import { BIN_STATUS_LABELS, BIN_STATUS_TONES, binStatusOf } from './binLabels';
import { BINS_MESSAGES } from './binsMessages';
import { BinTypeLabel } from './BinTypeLabel';

interface Column {
  label: string;
  /** 이 열로 정렬할 때 보내는 key. 없으면 정렬하지 않는 열 */
  sortKey?: BinSortKey;
  numeric?: boolean;
}

const COLUMNS: readonly Column[] = [
  { label: '수거함', sortKey: 'bin_name' },
  { label: '구역', sortKey: 'zone' },
  { label: '유형' },
  { label: '상태' },
  { label: '적재율(%)', sortKey: 'fill_pct', numeric: true },
  { label: '경보 기준(%)', numeric: true },
  { label: '초과 폭(%p)', sortKey: 'excess_pct', numeric: true },
  { label: '측정 시각', sortKey: 'measured_at' },
  { label: '최근 수거 시각', sortKey: 'last_collected_at' },
  { label: '점검 요청' },
];

/** 탭마다 정렬할 수 있는 열. 수거 권장은 정렬이 고정(R1)이고, 미확인은 값이 없는 열로 정렬하지 않는다. */
const SORTABLE_KEYS: Record<BinListTab, readonly BinSortKey[]> = {
  recommended: [],
  all: ['bin_name', 'zone', 'fill_pct', 'excess_pct', 'measured_at', 'last_collected_at'],
  unknown: ['bin_name', 'zone', 'last_collected_at'],
};

/** 같은 열을 다시 누르면 방향을 바꾸고, 다른 열을 누르면 오름차순으로 시작한다. */
function nextSort(current: BinSort | null, key: BinSortKey): BinSort {
  if (current?.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  return { key, direction: 'asc' };
}

function ariaSortOf(sort: BinSort | null, key: BinSortKey): 'ascending' | 'descending' | 'none' {
  if (sort?.key !== key) return 'none';
  return sort.direction === 'asc' ? 'ascending' : 'descending';
}

function sortIcon(sort: BinSort | null, key: BinSortKey): string {
  if (sort?.key !== key) return '↕';
  return sort.direction === 'asc' ? '▲' : '▼';
}

interface BinTableProps {
  area: Area;
  tab: BinListTab;
  rows: readonly BinRow[];
  sort: BinSort | null;
  zoneNames: ReadonlyMap<string, string>;
  onSort: (sort: BinSort) => void;
  /** 행의 상세 링크를 일반 클릭할 때(이동 전). 목록 위치를 기억한다. 새 탭·새 창으로 열면 부르지 않는다. */
  onOpenBin: (binId: string) => void;
}

/**
 * 수거함 표(R-5 ③④). 숫자 열은 오른쪽 정렬, 상태는 글자와 색을 함께 쓴다. 값이 없으면 '—'이고
 * 미확인은 상태를 '미확인'으로 쓰며 0으로 바꾸지 않는다. 좁은 화면에서는 가로로 스크롤한다.
 */
export function BinTable({ area, tab, rows, sort, zoneNames, onSort, onOpenBin }: BinTableProps) {
  const sortable = SORTABLE_KEYS[tab];
  return (
    <div className="table-scroll">
      <table className="data-table bin-table">
        <caption className="visually-hidden">수거함 목록</caption>
        <thead>
          <tr>
            {COLUMNS.map((column) => {
              const key = column.sortKey && sortable.includes(column.sortKey) ? column.sortKey : null;
              const className = column.numeric ? 'num' : undefined;
              if (!key) {
                return (
                  <th key={column.label} scope="col" className={className}>
                    {column.label}
                  </th>
                );
              }
              return (
                <th key={column.label} scope="col" className={className} aria-sort={ariaSortOf(sort, key)}>
                  <button type="button" className="sort-button" onClick={() => onSort(nextSort(sort, key))}>
                    {column.label}
                    <span className="sort-button__icon" aria-hidden="true">
                      {sortIcon(sort, key)}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const status = binStatusOf(row.is_over_threshold);
            return (
              <tr key={row.bin_id}>
                <th scope="row">
                  <Link
                    className="bin-link"
                    to={binDetailPathFor(area, row.bin_id)}
                    data-bin-id={row.bin_id}
                    onClick={(event) => {
                      if (isPlainClick(event)) onOpenBin(row.bin_id);
                    }}
                  >
                    <span className="bin-link__name">{row.bin_name}</span>{' '}
                    <span className="bin-link__id">{row.bin_id}</span>
                  </Link>
                </th>
                <td>{zoneLabel(zoneNames, row)}</td>
                <td>
                  <BinTypeLabel type={row.bin_type} />
                </td>
                <td>
                  <StatusBadge tone={BIN_STATUS_TONES[status]} label={BIN_STATUS_LABELS[status]} />
                </td>
                <td className="num">{formatPercent(row.fill_pct)}</td>
                <td className="num">{formatPercent(row.threshold_pct)}</td>
                <td className="num">{formatExcessPct(row.excess_pct)}</td>
                <td className="time">{row.measured_at ?? NO_VALUE}</td>
                <td className="time">{row.last_collected_at ?? NO_VALUE}</td>
                <td>
                  {row.has_open_request ? (
                    <span className="open-request">{BINS_MESSAGES.openRequest}</span>
                  ) : (
                    NO_VALUE
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
