import { useId } from 'react';
import { useSearchParams } from 'react-router';
import { TabList, TabPanel } from '../../components/Tabs';
import { DelegationsTab } from './DelegationsTab';
import { HistoryTab } from './HistoryTab';
import { MenusTab } from './MenusTab';
import { availableTabs, resolveTab, usePermissionAccess } from './permissionAccess';
import { PERMISSIONS_MESSAGES, TAB_LABELS, type PermissionTab } from './permissionLabels';
import { RolesTab } from './RolesTab';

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
          <TabList
            idPrefix={idPrefix}
            label="권한·메뉴 관리 구분"
            tabs={tabs}
            labels={TAB_LABELS}
            active={active}
            onSelect={selectTab}
          />
          <TabPanel idPrefix={idPrefix} tab={active}>
            {active === 'roles' && <RolesTab access={access} />}
            {active === 'delegations' && <DelegationsTab access={access} />}
            {active === 'history' && <HistoryTab />}
            {active === 'menus' && <MenusTab />}
          </TabPanel>
        </>
      )}
    </section>
  );
}
