import type { MenuOptionGroup } from './menuOptions';

/** 메뉴 선택지(영역별 묶음, 사용자 영역 다음 관리자 영역) */
export function MenuSelectOptions({ groups }: { groups: readonly MenuOptionGroup[] }) {
  return (
    <>
      {groups.map((group) => (
        <optgroup key={group.area} label={group.label}>
          {group.options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.name}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}
