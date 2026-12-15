"""Unit tests for the stale-command buffer and the reconnect backoff."""

from husky_ros1_relay.timing import Backoff, LatestCommand
import pytest


def test_fresh_command_is_sent_once():
    buf = LatestCommand(0.2)
    buf.put('a', 10.0)
    assert buf.pending()
    assert buf.take(10.1) == 'a'
    assert not buf.pending()
    assert buf.take(10.1) is None  # never re-sent


def test_stale_command_is_dropped():
    buf = LatestCommand(0.2)
    buf.put('a', 10.0)
    assert buf.take(10.21) is None
    assert buf.dropped_stale == 1
    assert not buf.pending()


def test_age_limit_is_inclusive():
    buf = LatestCommand(0.25)
    buf.put('a', 1.0)
    assert buf.take(1.25) == 'a'


def test_newer_command_replaces_unsent_one():
    buf = LatestCommand(0.2)
    buf.put('old', 1.0)
    buf.put('new', 1.05)
    assert buf.take(1.1) == 'new'
    assert buf.dropped_replaced == 1


def test_clear_on_disconnect():
    buf = LatestCommand(0.2)
    buf.put('a', 1.0)
    buf.clear()
    assert buf.take(1.0) is None
    assert buf.dropped_stale == 0


def test_clock_going_backwards_drops():
    buf = LatestCommand(0.2)
    buf.put('a', 5.0)
    assert buf.take(4.0) is None


def test_bad_age_rejected():
    with pytest.raises(ValueError):
        LatestCommand(0.0)


def test_backoff_grows_caps_and_resets():
    b = Backoff(1.0, 5.0, 2.0)
    assert [b.next_delay() for _ in range(5)] == [1.0, 2.0, 4.0, 5.0, 5.0]
    b.reset()
    assert b.next_delay() == 1.0


def test_backoff_constant_with_factor_one():
    b = Backoff(1.0, 1.0, 1.0)
    assert [b.next_delay() for _ in range(3)] == [1.0, 1.0, 1.0]


@pytest.mark.parametrize('args', [(0.0, 5.0, 2.0), (2.0, 1.0, 2.0), (1.0, 5.0, 0.5)])
def test_backoff_bad_params(args):
    with pytest.raises(ValueError):
        Backoff(*args)
