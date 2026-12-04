# 데이터 파일·업로드 반영

<!-- 색인은 `.claude/PROJECT.md`. 하위 에이전트는 이 파일을 직접 수정하지 않습니다. -->

## 코딩 규약 & 주의사항
- **ID와 파일 값**: CSV·XLSX의 ID는 문자열로 읽어 앞자리 0을 지킨다. pandas를 쓰면 `dtype=str, keep_default_na=False`로 읽는다.
- **업로드 반영**: `.xlsx`(`result` 시트)와 `.csv`를 받고, 파일 내용은 DB에 저장한다. 기준 기간은 파일에서 읽는다. `bin_latest`·`bin_hourly`는 같은 기간일 때만 한 트랜잭션으로 함께 반영한다. 같은 내용이면 집계 행을 재사용하고, 실패하면 직전 활성 결과를 유지한다. 오류 행 CSV에는 UTF-8 BOM을 넣는다. 파일은 LONGBLOB으로 저장하고 드라이버가 16진 문자열로 보내므로 MariaDB `max_allowed_packet`의 약 절반(기본 16MiB면 약 8MiB)까지만 올릴 수 있다(넘으면 400 `FILE_TOO_LARGE`).

## 관련 파일
- `backend/app/raw_data`(원본 CSV 적재·별도 데이터 관리), `backend/app/results`(전처리 결과 업로드·검증·반영·현재 결과). 원본 적재 명령은 `backend/app/cli.py`의 `load-raw`다(사용 순서는 `local-env.md`).
- `tools/csv_to_xlsx.py`: SYNCBOX 결과 CSV를 웹앱 업로드용 XLSX(`result` 시트, 값만, ID 문자열)로 바꾸고 원본과 셀 단위로 대조한다. 사용법은 파일 머리 주석에 있다.
- `재활용_수거_우선순위/`: 명세, 질문지, `샘플 CSV/`(원본 입력), `SYNCBOX_결과/`(SYNCBOX에서 내보낸 결과 CSV·XLSX, 업로드 테스트 입력), `EDU_로고.png`.
