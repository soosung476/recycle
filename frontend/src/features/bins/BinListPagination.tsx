import { useId } from 'react';
import type { BinPageSize } from '../../api/types';
import { FormSelectField } from '../../components/form/FormSelectField';
import { formatCount } from '../dashboard/format';
import { BIN_PAGE_SIZES } from './binValidation';

type PageItem = number | 'gap-before' | 'gap-after';

/** 보일 쪽 번호: 쪽이 7개 이하면 모두, 넘으면 첫 쪽·현재 쪽 앞뒤·마지막 쪽과 생략 표시 */
function pageItems(page: number, lastPage: number): PageItem[] {
  if (lastPage <= 7) return Array.from({ length: lastPage }, (_unused, index) => index + 1);
  const pages = [...new Set([1, page - 1, page, page + 1, lastPage])]
    .filter((value) => value >= 1 && value <= lastPage)
    .sort((a, b) => a - b);
  const items: PageItem[] = [];
  pages.forEach((value, index) => {
    const previous = pages[index - 1];
    if (previous !== undefined && value - previous > 1) {
      items.push(value < page ? 'gap-before' : 'gap-after');
    }
    items.push(value);
  });
  return items;
}

interface BinListPaginationProps {
  /** 표에 보이는 응답의 전체 행 수 */
  total: number;
  /** 표에 보이는 응답의 쪽(서버가 보정한 값) */
  page: number;
  /** 표에 보이는 응답의 한 페이지 행 수 */
  pageSize: BinPageSize;
  /**
   * 행 수 선택란 값(적용된 조건). 새 행 수를 불러오는 동안에는 응답의 행 수와 다를 수 있다.
   * 쪽 계산은 항상 같은 응답의 total·page·pageSize로 해서 '총 N개 중 a–b'와 이전·다음이 보이는 표와 맞게 한다.
   */
  selectedPageSize: BinPageSize;
  onPage: (page: number) => void;
  onPageSize: (pageSize: BinPageSize) => void;
}

/**
 * 표 아래쪽 행 수 선택(10·20·50, U7)과 페이지 이동(이전·쪽 번호·다음), '총 N개 중 a–b'.
 * 결과가 0개면 행 수 선택만 둔다.
 */
export function BinListPagination({
  total,
  page,
  pageSize,
  selectedPageSize,
  onPage,
  onPageSize,
}: BinListPaginationProps) {
  const idPrefix = useId();
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);

  return (
    <div className="pagination">
      <div className="pagination__size">
        <FormSelectField
          id={`${idPrefix}-size`}
          label="한 페이지 행 수"
          value={String(selectedPageSize)}
          onChange={(event) => {
            const next = BIN_PAGE_SIZES.find((size) => String(size) === event.target.value);
            if (next) onPageSize(next);
          }}
        >
          {BIN_PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}개
            </option>
          ))}
        </FormSelectField>
      </div>
      {total > 0 && (
        <>
          <p className="pagination__summary" aria-live="polite">
            총 {formatCount(total)}개 중 {formatCount(first)}–{formatCount(last)}
          </p>
          <nav className="pagination__nav" aria-label="페이지 이동">
            <button
              type="button"
              className="button button--secondary button--small"
              disabled={page <= 1}
              onClick={() => onPage(page - 1)}
            >
              이전
            </button>
            {pageItems(page, lastPage).map((item) =>
              typeof item === 'number' ? (
                <button
                  key={item}
                  type="button"
                  className="button button--secondary button--small pagination__page"
                  aria-label={`${item}쪽`}
                  aria-current={item === page ? 'page' : undefined}
                  onClick={() => onPage(item)}
                >
                  {item}
                </button>
              ) : (
                <span key={item} className="pagination__gap" aria-hidden="true">
                  …
                </span>
              ),
            )}
            <button
              type="button"
              className="button button--secondary button--small"
              disabled={page >= lastPage}
              onClick={() => onPage(page + 1)}
            >
              다음
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
