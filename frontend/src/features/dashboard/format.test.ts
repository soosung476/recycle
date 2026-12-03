import { describe, expect, it } from 'vitest';
import {
  formatClockKst,
  formatCount,
  formatPercent,
  formatPeriodRange,
  formatSignedCount,
  hourLabel,
  hourStartsOf,
  NO_VALUE,
  periodEndOf,
  splitPeriodStart,
  toPeriodStart,
  zoneDisplayNames,
  zoneLabel,
} from './format';

/** master.csv의 구역 15개(이름이 같은 쌍 PZ002·PZ005, PZ004·PZ015 포함) */
const MASTER_ZONES = [
  ['PZ001', '금촌2동 행정복지센터'],
  ['PZ002', '운정1동 행정복지센터'],
  ['PZ003', '문산 행정복지센터'],
  ['PZ004', '월롱면 행정복지센터'],
  ['PZ005', '운정1동 행정복지센터'],
  ['PZ006', '중앙도서관'],
  ['PZ007', '운정3동 행정복지센터'],
  ['PZ008', '금촌3동 행정복지센터'],
  ['PZ009', '산내마을 9단지(908동 분리수거장)'],
  ['PZ010', '산내마을 9단지(912동 분리수거장)'],
  ['PZ011', '파주시 자원봉사센터'],
  ['PZ012', '파주중앙도서관'],
  ['PZ013', '운정5동행정복지센터'],
  ['PZ014', '파주읍행정복지센터'],
  ['PZ015', '월롱면 행정복지센터'],
].map(([zone_id, zone_name]) => ({ zone_id, zone_name }));

describe('건수·개수(R-4 ①④)', () => {
  it('천 단위 쉼표를 쓴다', () => {
    expect(formatCount(1234)).toBe('1,234');
    expect(formatCount(1234567)).toBe('1,234,567');
    expect(formatCount(999)).toBe('999');
  });

  it('실제 0은 0으로, 값이 없으면 —로 쓴다(0으로 바꾸지 않는다)', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(null)).toBe(NO_VALUE);
    expect(formatCount(undefined)).toBe('—');
    expect(formatCount(Number.NaN)).toBe('—');
  });
});

describe('적재율·비율(R-4 ②④)', () => {
  it('소수 1자리와 %를 쓴다', () => {
    expect(formatPercent(12.345)).toBe('12.3%');
    expect(formatPercent(80)).toBe('80.0%');
    expect(formatPercent(0)).toBe('0.0%');
    expect(formatPercent(100)).toBe('100.0%');
    expect(formatPercent(66.66666)).toBe('66.7%');
  });

  it('값이 없으면 —다', () => {
    expect(formatPercent(null)).toBe('—');
  });
});

describe('차이(R-4 ③)', () => {
  it('부호를 붙이고 0은 부호 없이 쓴다', () => {
    expect(formatSignedCount(12)).toBe('+12');
    expect(formatSignedCount(-5)).toBe('-5');
    expect(formatSignedCount(0)).toBe('0');
    expect(formatSignedCount(-0)).toBe('0');
    expect(formatSignedCount(1234)).toBe('+1,234');
    expect(formatSignedCount(-1234)).toBe('-1,234');
    expect(formatSignedCount(null)).toBe('—');
  });
});

describe('구역 표시명(R-4 ⑤, S4)', () => {
  it('15개 구역 목록에서는 이름이 겹치는 PZ002·PZ005·PZ004·PZ015만 이름 · ID로 쓴다', () => {
    const names = zoneDisplayNames(MASTER_ZONES);
    expect(names.get('PZ002')).toBe('운정1동 행정복지센터 · PZ002');
    expect(names.get('PZ005')).toBe('운정1동 행정복지센터 · PZ005');
    expect(names.get('PZ004')).toBe('월롱면 행정복지센터 · PZ004');
    expect(names.get('PZ015')).toBe('월롱면 행정복지센터 · PZ015');
    expect(names.get('PZ001')).toBe('금촌2동 행정복지센터');
    const withId = MASTER_ZONES.filter((zone) => names.get(zone.zone_id)?.includes(' · ')).map(
      (zone) => zone.zone_id,
    );
    expect(withId).toEqual(['PZ002', 'PZ004', 'PZ005', 'PZ015']);
  });

  it('PZ001·PZ002 두 개만 있는 목록에서는 둘 다 이름만 쓴다(조회 범위 안에서만 겹침을 본다)', () => {
    const names = zoneDisplayNames(MASTER_ZONES.slice(0, 2));
    expect(names.get('PZ001')).toBe('금촌2동 행정복지센터');
    expect(names.get('PZ002')).toBe('운정1동 행정복지센터');
  });

  it('목록에 없는 구역은 구분할 수 있게 이름 · ID로 쓴다', () => {
    const names = zoneDisplayNames(MASTER_ZONES.slice(0, 1));
    expect(zoneLabel(names, MASTER_ZONES[0])).toBe('금촌2동 행정복지센터');
    expect(zoneLabel(names, MASTER_ZONES[5])).toBe('중앙도서관 · PZ006');
  });
});

describe('기간 종료 시각(R-4 ⑥, F6)', () => {
  it('시작 + 12시간이고 날짜·연도가 넘어가도 맞다', () => {
    expect(periodEndOf('2026-11-29 00:00:00')).toBe('2026-11-29 12:00:00');
    expect(periodEndOf('2026-11-28 18:00:00')).toBe('2026-11-29 06:00:00');
    expect(periodEndOf('2026-12-31 12:00:00')).toBe('2027-01-01 00:00:00');
    expect(periodEndOf('2028-02-28 13:00:00')).toBe('2028-02-29 01:00:00');
  });

  it('형식이 다르거나 없는 날짜면 null이다', () => {
    expect(periodEndOf('2026-11-29T00:00:00')).toBeNull();
    expect(periodEndOf('2026-02-30 00:00:00')).toBeNull();
    expect(formatPeriodRange('2026-11-28 18:00:00')).toBe(
      '2026-11-28 18:00:00 ~ 2026-11-29 06:00:00',
    );
  });

  it('기간의 12개 정시를 만든다(자정을 넘는 기간 포함)', () => {
    const hours = hourStartsOf('2026-11-28 18:00:00');
    expect(hours).toHaveLength(12);
    expect(hours[0]).toBe('2026-11-28 18:00:00');
    expect(hours[6]).toBe('2026-11-29 00:00:00');
    expect(hours[11]).toBe('2026-11-29 05:00:00');
    expect(hours.map(hourLabel).slice(5, 8)).toEqual(['23:00', '00:00', '01:00']);
  });
});

describe('입력값 변환', () => {
  it('날짜와 정시로 기간 시작을 만들고, 기간 시작을 입력값으로 나눈다', () => {
    expect(toPeriodStart('2026-11-28', '07')).toBe('2026-11-28 07:00:00');
    expect(toPeriodStart('', '07')).toBeNull();
    expect(toPeriodStart('2026-02-30', '00')).toBeNull();
    expect(splitPeriodStart('2026-11-28 07:00:00')).toEqual({ date: '2026-11-28', hour: '07' });
    expect(splitPeriodStart(null)).toEqual({ date: '', hour: '00' });
  });

  it('epoch 밀리초를 KST 시:분:초로 쓴다', () => {
    // 2026-12-03 01:02:03 UTC = 10:02:03 KST
    expect(formatClockKst(Date.UTC(2026, 11, 3, 1, 2, 3))).toBe('10:02:03');
  });
});
