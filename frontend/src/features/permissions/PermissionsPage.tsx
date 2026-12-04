import { useId, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { DelegationsTab } from './DelegationsTab';
import { HistoryTab } from './HistoryTab';
import { MenusTab } from './MenusTab';
import { availableTabs, resolveTab, usePermissionAccess } from './permissionAccess';
import { PERMISSIONS_MESSAGES, TAB_LABELS, type PermissionTab } from './permissionLabels';
import { RolesTab } from './RolesTab';

function tabId(idPrefix: string, tab: PermissionTab): string {
  return `${idPrefix}-tab-${tab}`;
}

function panelId(idPrefix: string, tab: PermissionTab): string {
  return `${idPrefix}-panel-${tab}`;
}

interface TabListProps {
  idPrefix: string;
  tabs: readonly PermissionTab[];
  active: PermissionTab;
  onSelect: (tab: PermissionTab) => void;
}

/** 탭 목록(role=tablist). 좌우 화살표·Home·End로 옮기고, 선택한 탭만 Tab 키 순서에 둔다. */
function PermissionTabList({ idPrefix, tabs, active, onSelect }: TabListProps) {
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
    <div className="tabs" role="tablist" aria-label="권한·메뉴 관리 구분">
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
          {TAB_LABELS[tab]}
        </button>
      ))}
    </div>
  );
}

/**
 * 권한·메뉴 관리(S6-2, `/admin/permissions`). 탭: 역할별 권한·위임·권한 이력·메뉴 설정(최고관리자만).
 * 선택한 탭은 URL 쿼리 `tab`에 남겨 새로 고침·뒤로 가기에도 유지한다. 메뉴가 없으면 최고관리자는 메뉴 설정 탭만 본다.
 */
export function PermissionsPage() {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const access = usePermissionAccess();
  const [params, setParams] = useSearchParams();
  const tabs = availableTabs(access);
  const active = resolveTab(params.get('tab'), tabs);

  function selectTab(tab: PermissionTab) {
    if (tab === active && params.get('tab') === tab) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('tab', tab);
        return next;
      },
      { replace: true },
    );
  }

  return (
    <section className="page page--dashboard page--permissions" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{PERMISSIONS_MESSAGES.title}</h1>
      </div>
      {!access.hasMenu && <p className="dashboard-notice">{PERMISSIONS_MESSAGES.menuOnlyNotice}</p>}
      {active && (
        <>
          <PermissionTabList idPrefix={idPrefix} tabs={tabs} active={active} onSelect={selectTab} />
          <div
            role="tabpanel"
            id={panelId(idPrefix, active)}
            aria-labelledby={tabId(idPrefix, active)}
            className="tab-panel"
            tabIndex={0}
          >
            {active === 'roles' && <RolesTab access={access} />}
            {active === 'delegations' && <DelegationsTab access={access} />}
            {active === 'history' && <HistoryTab />}
            {active === 'menus' && <MenusTab />}
          </div>
        </>
      )}
    </section>
  );
}
