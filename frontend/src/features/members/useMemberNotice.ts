import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { memberNoticeOf, withoutMemberNotice } from './membersSlice';

/**
 * 등록·삭제 뒤 라우터 state로 넘어온 완료 안내를 이 화면을 열 때 한 번만 꺼낸다.
 * 꺼낸 뒤에는 history state에서 안내만 지워(목록 복원용 등 다른 값은 유지) 다른 화면에 갔다가
 * 뒤로·앞으로 가기로 이 기록에 돌아와도 안내가 다시 보이지 않게 한다.
 */
export function useMemberNotice() {
  const location = useLocation();
  const navigate = useNavigate();
  const [notice, setNotice] = useState(() => memberNoticeOf(location.state));

  useEffect(() => {
    if (memberNoticeOf(location.state) === null) return;
    void navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: withoutMemberNotice(location.state) },
    );
  }, [location, navigate]);

  return [notice, setNotice] as const;
}
