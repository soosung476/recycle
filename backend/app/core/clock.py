"""현재 시각 주입 지점.

시간에 따라 결과가 바뀌는 로직(로그인 잠금, 토큰 만료·회전)은 `datetime.now()`를 직접 부르지 않고
라우터가 `clock: ClockDep`으로 받은 시계의 값(`clock()`)을 서비스에 넘긴다. 테스트는
`app.dependency_overrides[get_clock]`로 시계를 바꿔 시각을 앞으로 옮길 수 있다.

시계는 KST naive 초 단위 `datetime`(DB `DATETIME`과 같은 형식)을 돌려준다.
"""

from collections.abc import Callable
from datetime import datetime
from typing import Annotated

from fastapi import Depends

from app.core.kst import now_kst

Clock = Callable[[], datetime]


def get_clock() -> Clock:
    return now_kst


ClockDep = Annotated[Clock, Depends(get_clock)]
