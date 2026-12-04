import type { KeyboardEvent, ReactNode } from 'react';

function tabId(idPrefix: string, tab: string): string {
  return `${idPrefix}-tab-${tab}`;
}

function panelId(idPrefix: string, tab: string): string {
  return `${idPrefix}-panel-${tab}`;
}

interface TabListProps<T extends string> {
  /** 한 화면의 탭·패널 id 접두사(useId). TabPanel에도 같은 값을 넘긴다. */
  idPrefix: string;
  /** 탭 목록의 이름(aria-label) */
  label: string;
  tabs: readonly T[];
  labels: Record<T, string>;
  active: T;
  onSelect: (tab: T) => void;
}

/**
 * 탭 목록(role=tablist). 좌우 화살표·Home·End로 옮기고, 선택한 탭만 Tab 키 순서에 둔다.
 * 선택한 탭은 aria-controls로 TabPanel(role=tabpanel)과 연결한다. 권한·메뉴 관리(S6-2)·별도 데이터 관리(S8)가 함께 쓴다.
 */
export function TabList<T extends string>({ idPrefix, label, tabs, labels, active, onSelect }: TabListProps<T>) {
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    onSelect(tabs[next]);
    document.getElementById(tabId(idPrefix, tabs[next]))?.focus();
  }

  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, index) => (
        <button
          key={tab}
          type="button"
          role="tab"
          id={tabId(idPrefix, tab)}
          className="tab"
          aria-selected={tab === active}
          aria-controls={tab === active ? panelId(idPrefix, tab) : undefined}
          tabIndex={tab === active ? 0 : -1}
          onClick={() => onSelect(tab)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          {labels[tab]}
        </button>
      ))}
    </div>
  );
}

/** 선택한 탭의 패널(role=tabpanel). 이름은 그 탭(aria-labelledby)이다. */
export function TabPanel({ idPrefix, tab, children }: { idPrefix: string; tab: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={panelId(idPrefix, tab)} aria-labelledby={tabId(idPrefix, tab)} className="tab-panel" tabIndex={0}>
      {children}
    </div>
  );
}
