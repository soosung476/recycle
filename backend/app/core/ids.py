"""UUID v7 생성기(E1, RFC 9562).

구조: 48비트 Unix 밀리초 | 버전 7 | 12비트 카운터(rand_a) | 변형 10 | 62비트 난수(rand_b).
같은 프로세스 안에서는 같은 밀리초·시계 역행에도 값이 항상 커지도록(단조 증가) 12비트 카운터를
쓴다(RFC 9562 6.2절 방법 1). 따라서 바이트(BINARY(16) 저장 형식)와 소문자 16진 문자열 모두
생성 순서대로 정렬된다. 여러 워커 프로세스 사이에서는 밀리초 단위까지만 순서가 보장된다.
"""

import secrets
import threading
import time
import uuid

_MAX_COUNTER = 0xFFF
_lock = threading.Lock()
_last_ms = 0
_counter = 0


def uuid7() -> uuid.UUID:
    global _last_ms, _counter
    with _lock:
        now_ms = time.time_ns() // 1_000_000
        if now_ms > _last_ms:
            _last_ms = now_ms
            # 카운터 시작값을 하위 절반으로 두어 같은 밀리초에 2048개 이상 여유를 남긴다.
            _counter = secrets.randbits(11)
        elif _counter < _MAX_COUNTER:
            _counter += 1
        else:
            # 카운터를 다 쓰면 다음 밀리초를 미리 쓴다(값은 계속 커진다).
            _last_ms += 1
            _counter = secrets.randbits(11)
        unix_ms, counter = _last_ms, _counter
    value = (unix_ms & 0xFFFF_FFFF_FFFF) << 80
    value |= 0x7 << 76
    value |= counter << 64
    value |= 0b10 << 62
    value |= secrets.randbits(62)
    return uuid.UUID(int=value)


def uuid7_unix_ms(value: uuid.UUID) -> int:
    """UUID v7에 담긴 생성 시각(Unix 밀리초)."""
    return value.int >> 80
