/** 조회 조건 변환·검사(S8 R-4). 기대값은 테스트가 따로 적는다. */
import { describe, expect, it } from 'vitest';
import { buildRawConditions, RAW_CONDITIONS, rawFieldOf, rawSearchArgs, sameConditions } from './rawDataConditions';

describe('buildRawConditions', () => {
  it('날짜는 시작일 00:00:00, 종료일 다음 날 00:00:00(월말·연말 넘김)', () => {
    expect(buildRawConditions('collections', { collected_from: '2026-11-30', collected_to: '2026-12-31' })).toEqual({
      ok: true,
      conditions: { collected_from: '2026-11-30 00:00:00', collected_to: '2027-01-01 00:00:00' },
    });
    expect(buildRawConditions('measurements', { measured_to: '2028-02-28' })).toEqual({
      ok: true,
      conditions: { measured_to: '2028-02-29 00:00:00' },
    });
  });

  it('시작일 = 종료일은 그 하루, 시작일 > 종료일은 종료일 오류', () => {
    expect(buildRawConditions('master', { loaded_from: '2026-12-01', loaded_to: '2026-12-01' })).toEqual({
      ok: true,
      conditions: { loaded_from: '2026-12-01 00:00:00', loaded_to: '2026-12-02 00:00:00' },
    });
    expect(buildRawConditions('master', { loaded_from: '2026-12-02', loaded_to: '2026-12-01' })).toEqual({
      ok: false,
      errors: { loaded_to: '종료일은 시작일과 같거나 뒤여야 합니다.' },
    });
  });

  it('없는 날짜·형식 위반은 그 입력란 오류', () => {
    expect(buildRawConditions('master', { loaded_from: '2026-02-30' })).toMatchObject({ ok: false, errors: { loaded_from: expect.any(String) } });
    expect(buildRawConditions('master', { loaded_to: '2026/12/01' })).toMatchObject({ ok: false, errors: { loaded_to: expect.any(String) } });
  });

  it('문자열은 서버와 같은 공백 제거 뒤 빈 값이면 싣지 않는다', () => {
    expect(buildRawConditions('master', { bin_id: '　B001 ', bin_name: '   ', zone_name: '' })).toEqual({
      ok: true,
      conditions: { bin_id: 'B001' },
    });
  });

  it('수치는 유한한 십진수만, 같으면 통과, 최소 > 최대는 최대 오류', () => {
    expect(buildRawConditions('measurements', { fill_min: ' 50.5 ', fill_max: '50.5' })).toEqual({
      ok: true,
      conditions: { fill_min: 50.5, fill_max: 50.5 },
    });
    expect(buildRawConditions('measurements', { fill_min: '-1', fill_max: '.5' })).toEqual({
      ok: true,
      conditions: { fill_min: -1, fill_max: 0.5 },
    });
    expect(buildRawConditions('master', { threshold_min: '91', threshold_max: '90' })).toEqual({
      ok: false,
      errors: { threshold_max: '최대는 최소보다 작을 수 없습니다.' },
    });
    for (const value of ['abc', '1e3', 'NaN', '-', '.', '1,000']) {
      expect(buildRawConditions('master', { threshold_min: value })).toEqual({
        ok: false,
        errors: { threshold_min: '숫자(십진수)로 입력하세요.' },
      });
    }
  });
});

describe('보조 함수', () => {
  it('rawFieldOf는 그 파일의 입력란만 맞춘다', () => {
    expect(rawFieldOf('master', 'threshold_max')).toBe('threshold_max');
    expect(rawFieldOf('master', 'fill_max')).toBeNull();
    expect(rawFieldOf('measurements', 'page')).toBeNull();
    expect(rawFieldOf('collections', undefined)).toBeNull();
  });

  it('sameConditions는 키·값이 모두 같을 때만 참', () => {
    expect(sameConditions({ a: 1, b: 'x' }, { b: 'x', a: 1 })).toBe(true);
    expect(sameConditions({ a: 1 }, { a: 1, b: 'x' })).toBe(false);
    expect(sameConditions({ a: 1 }, { a: '1' })).toBe(false);
  });
});

describe('rawSearchArgs', () => {
  /** 실제로 보내는 JSON 본문(undefined 조건은 싣지 않는다) */
  const sent = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

  it('파일 종류의 검색 본문으로 바꾸고 비운 조건은 본문에 싣지 않는다', () => {
    const master = rawSearchArgs('master', { bin_id: 'B001', threshold_min: 80, loaded_to: '2026-12-02 00:00:00' }, 2, 50);
    expect(master.kind).toBe('master');
    expect(sent(master.body)).toEqual({ bin_id: 'B001', threshold_min: 80, loaded_to: '2026-12-02 00:00:00', page: 2, size: 50 });

    const measurements = rawSearchArgs('measurements', { fill_min: -1, fill_max: 0.5, measurement_id: 'M1' }, 1, 20);
    expect(measurements.kind).toBe('measurements');
    expect(sent(measurements.body)).toEqual({ fill_min: -1, fill_max: 0.5, measurement_id: 'M1', page: 1, size: 20 });

    const collections = rawSearchArgs('collections', {}, 1, 10);
    expect(collections.kind).toBe('collections');
    expect(sent(collections.body)).toEqual({ page: 1, size: 10 });
  });

  it('그 종류에 없는 조건과 값 형식이 다른 조건은 싣지 않는다', () => {
    const collections = rawSearchArgs('collections', { fill_min: 1, collected_from: '2026-11-30 00:00:00' }, 1, 20);
    expect(sent(collections.body)).toEqual({ collected_from: '2026-11-30 00:00:00', page: 1, size: 20 });
    const master = rawSearchArgs('master', { threshold_min: '80', bin_name: 3 }, 1, 20);
    expect(sent(master.body)).toEqual({ page: 1, size: 20 });
  });

  it.each(['master', 'measurements', 'collections'] as const)(
    '%s: 조건 정의의 모든 입력란에 값이 있으면 모두 본문에 실린다(본문 생성에서 빠진 필드가 없다)',
    (kind) => {
      const fields: readonly { name: string; input: string }[] = RAW_CONDITIONS[kind].fields;
      const conditions = Object.fromEntries(
        fields.map((field, index) => [field.name, field.input === 'number' ? index + 0.5 : `값-${field.name}`]),
      );
      const body = sent(rawSearchArgs(kind, conditions, 3, 50).body);
      expect(body).toEqual({ ...conditions, page: 3, size: 50 });
      expect(Object.keys(conditions)).toHaveLength(fields.length);
    },
  );

  it('rawFieldOf는 서버 field가 null이어도 조건 영역 위에 보이게 null을 준다', () => {
    expect(rawFieldOf('master', null)).toBeNull();
  });
});
