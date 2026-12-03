"""SYNCBOX 정상 출력 CSV -> 웹앱 전달용 XLSX(result 시트, 값만).

- 첫 행 헤더 유지, ID·시각·이름은 문자열(셀 서식 '@'), 수치 열만 숫자.
- 빈 문자열은 빈 셀로 둔다(미확인 상태 유지).
- 변환 후 다시 읽어 CSV와 셀 단위로 대조한다(불일치하면 AssertionError).

사용(저장소 루트에서, 같은 폴더에 같은 이름의 .xlsx를 만들거나 덮어씀):
    uv run --no-project --with openpyxl python tools/csv_to_xlsx.py <csv> [<csv> ...]
예:
    uv run --no-project --with openpyxl python tools/csv_to_xlsx.py \\
        "재활용_수거_우선순위/SYNCBOX_결과/2026-11-29_00-12/bin_latest.csv" \\
        "재활용_수거_우선순위/SYNCBOX_결과/2026-11-29_00-12/bin_hourly.csv"
"""
import csv
import sys
from decimal import Decimal
from pathlib import Path

from openpyxl import Workbook, load_workbook

NUMERIC = {
    'fill_pct', 'threshold_pct', 'is_over_threshold',
    'measurement_count', 'over_count', 'avg_fill_pct',
}


def to_number(s):
    return int(s) if s.lstrip('-').isdigit() else float(s)


def convert(src: Path) -> Path:
    with src.open(encoding='utf-8', newline='') as f:
        rows = list(csv.reader(f))
    header, body = rows[0], rows[1:]
    wb = Workbook()
    ws = wb.active
    ws.title = 'result'
    ws.append(header)
    for c in ws[1]:
        c.number_format = '@'
    for r in body:
        out = []
        for col, v in zip(header, r):
            if v == '':
                out.append(None)
            elif col in NUMERIC:
                out.append(to_number(v))
            else:
                out.append(v)
        ws.append(out)
        for col, c in zip(header, ws[ws.max_row]):
            if col not in NUMERIC:
                c.number_format = '@'
    dst = src.with_suffix('.xlsx')
    wb.save(dst)
    verify(src, dst, header, body)
    return dst


def verify(src, dst, header, body):
    wb = load_workbook(dst, read_only=True)
    assert wb.sheetnames == ['result'], wb.sheetnames
    got = list(wb['result'].iter_rows(values_only=True))
    assert list(got[0]) == header, 'header mismatch'
    assert len(got) - 1 == len(body), f'row count {len(got) - 1} != {len(body)}'
    for i, (g, e) in enumerate(zip(got[1:], body), start=2):
        for col, gv, ev in zip(header, g, e):
            if ev == '':
                assert gv is None, (i, col, gv)
            elif col in NUMERIC:
                assert isinstance(gv, (int, float)), (i, col, gv)
                assert Decimal(str(gv)) == Decimal(ev), (i, col, gv, ev)
            else:
                assert isinstance(gv, str) and gv == ev, (i, col, gv, ev)
    print(f'OK {dst} rows={len(body)} cols={len(header)}')


if __name__ == '__main__':
    for p in sys.argv[1:]:
        convert(Path(p))
