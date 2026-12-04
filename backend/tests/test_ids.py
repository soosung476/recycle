import time
import uuid

import pytest

from app.core import ids
from app.core.ids import uuid7, uuid7_unix_ms


def test_uuid7_version_and_variant() -> None:
    value = uuid7()
    assert value.version == 7
    assert value.variant == uuid.RFC_4122


def test_uuid7_embeds_current_unix_millis() -> None:
    before = time.time_ns() // 1_000_000
    value = uuid7()
    after = time.time_ns() // 1_000_000
    assert before <= uuid7_unix_ms(value) <= after + 1


def test_consecutive_uuid7_sort_in_generation_order() -> None:
    generated = [uuid7() for _ in range(10_000)]

    assert len(set(generated)) == len(generated)
    # 저장 형식(BINARY(16) 바이트)과 문자열 모두 생성 순서대로 정렬된다.
    assert sorted(generated, key=lambda u: u.bytes) == generated
    assert sorted(str(u) for u in generated) == [str(u) for u in generated]


@pytest.fixture
def frozen_clock(monkeypatch: pytest.MonkeyPatch):
    state = {"ns": 1_800_000_000_000 * 1_000_000}
    monkeypatch.setattr(ids.time, "time_ns", lambda: state["ns"])
    monkeypatch.setattr(ids, "_last_ms", 0)
    monkeypatch.setattr(ids, "_counter", 0)
    return state


def test_same_millisecond_values_still_increase(frozen_clock) -> None:
    generated = [uuid7() for _ in range(100)]
    assert sorted(generated, key=lambda u: u.bytes) == generated
    assert {uuid7_unix_ms(u) for u in generated} == {1_800_000_000_000}


def test_clock_going_backwards_keeps_order(frozen_clock) -> None:
    first = uuid7()
    frozen_clock["ns"] -= 5_000 * 1_000_000  # 시계가 5초 뒤로 감
    second = uuid7()
    assert second.bytes > first.bytes


def test_counter_overflow_moves_to_next_millisecond(frozen_clock) -> None:
    generated = [uuid7() for _ in range(5_000)]  # 12비트 카운터(4096)를 넘김
    assert sorted(generated, key=lambda u: u.bytes) == generated
    assert uuid7_unix_ms(generated[-1]) > 1_800_000_000_000
