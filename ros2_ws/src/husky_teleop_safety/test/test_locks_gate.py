"""Unit tests for the safety lock state machine and the AI speed gate."""

from husky_teleop_safety.gate import GateParams, SpeedGate
from husky_teleop_safety.locks import LockParams, SafetyLocks
import pytest


# --- locks ------------------------------------------------------------------------------
def test_link_locked_until_first_heartbeat():
    locks = SafetyLocks()
    locks.update(10.0)
    assert locks.link_locked
    locks.on_heartbeat(10.0)
    assert not locks.link_locked


def test_link_lock_can_start_released():
    locks = SafetyLocks(LockParams(lock_until_first_heartbeat=False))
    locks.update(100.0)
    assert not locks.link_locked


def test_link_lock_engages_after_timeout_and_releases():
    locks = SafetyLocks()
    locks.on_heartbeat(0.0)
    locks.update(1.5)
    assert not locks.link_locked
    locks.update(1.51)
    assert locks.link_locked
    events = locks.pop_events()
    assert any('ENGAGED' in e for e in events)
    locks.on_heartbeat(5.0)
    assert not locks.link_locked
    assert any('released' in e for e in locks.pop_events())
    assert locks.pop_events() == []


def test_stop_is_latched_until_resume():
    locks = SafetyLocks()
    locks.on_stop()
    locks.on_heartbeat(1.0)
    locks.update(100.0)
    assert locks.stop_locked
    locks.on_resume()
    assert not locks.stop_locked


def test_repeated_same_mode_does_not_clear_stop():
    locks = SafetyLocks()
    locks.on_mode('auto')
    locks.on_stop()
    for _ in range(5):
        locks.on_mode('auto')
    assert locks.stop_locked


def test_first_mode_message_does_not_clear_stop():
    locks = SafetyLocks()
    locks.on_stop()
    locks.on_mode('manual')
    assert locks.stop_locked


def test_mode_change_clears_stop():
    locks = SafetyLocks()
    locks.on_mode('manual')
    locks.on_stop()
    locks.on_mode('auto')
    assert not locks.stop_locked


def test_mode_change_clear_can_be_disabled():
    locks = SafetyLocks(LockParams(clear_stop_on_mode_change=False))
    locks.on_mode('manual')
    locks.on_stop()
    locks.on_mode('auto')
    assert locks.stop_locked


def test_mission_start_clears_stop_but_pause_does_not():
    locks = SafetyLocks()
    locks.on_stop()
    locks.on_mission_cmd('pause')
    locks.on_mission_cmd('stop')
    assert locks.stop_locked
    locks.on_mission_cmd('start')
    assert not locks.stop_locked


def test_manual_lock_follows_mode_and_invalid_ignored():
    locks = SafetyLocks()
    assert not locks.manual_locked
    locks.on_mode('manual')
    assert locks.manual_locked
    assert not locks.on_mode('xyz')
    assert locks.manual_locked
    locks.on_mode('AUTO')
    assert not locks.manual_locked


def test_invalid_timeout_rejected():
    with pytest.raises(ValueError):
        SafetyLocks(LockParams(heartbeat_timeout_s=0.0))


# --- gate -------------------------------------------------------------------------------
def test_gate_disabled_passes_through():
    gate = SpeedGate(GateParams(enabled=False))
    assert gate.on_cmd(0.4, -0.3, 0.0) == (0.4, -0.3)


def test_gate_enabled_without_scale_is_failsafe_zero():
    gate = SpeedGate(GateParams(enabled=True))
    assert gate.on_cmd(0.4, 0.3, 0.0) == (0.0, 0.0)


def test_gate_scales_and_times_out():
    gate = SpeedGate(GateParams(enabled=True, scale_rise_per_s=100.0))
    gate.on_scale(0.4, 0.0)
    gate.scale(0.1)
    lin, ang = gate.on_cmd(0.5, 1.0, 0.1)
    assert lin == pytest.approx(0.2)
    assert ang == pytest.approx(0.4)
    # no new scale for > 1 s -> 0
    assert gate.on_cmd(0.5, 1.0, 1.2) == (0.0, 0.0)


def test_gate_scale_clamped_and_nan():
    gate = SpeedGate(GateParams(enabled=True, scale_rise_per_s=100.0))
    gate.on_scale(7.0, 0.0)
    assert gate.scale(0.5) == pytest.approx(1.0)
    gate.on_scale(float('nan'), 0.6)
    assert gate.scale(0.6) == 0.0
    gate.on_scale(-1.0, 0.7)
    assert gate.scale(0.7) == 0.0


def test_gate_decrease_immediate_increase_rate_limited():
    gate = SpeedGate(GateParams(enabled=True, scale_rise_per_s=0.5))
    gate.on_scale(1.0, 0.0)
    gate.scale(0.0)
    assert gate.scale(0.5) == pytest.approx(0.25)
    gate.on_scale(1.0, 0.5)
    assert gate.scale(1.0) == pytest.approx(0.5)
    gate.on_scale(0.0, 1.0)
    assert gate.scale(1.0) == 0.0


def test_gate_lock_forces_zero():
    gate = SpeedGate(GateParams(enabled=False))
    gate.set_lock('/safety/lock/stop', True)
    assert gate.on_cmd(0.5, 0.5, 0.0) == (0.0, 0.0)
    gate.set_lock('/safety/lock/stop', False)
    assert gate.on_cmd(0.5, 0.5, 0.1) == (0.5, 0.5)


def test_gate_zero_burst_after_input_stops():
    gate = SpeedGate(GateParams(input_timeout_s=0.25, zero_burst=3))
    assert not gate.step(0.0)  # nothing at startup
    gate.on_cmd(0.5, 0.0, 1.0)
    assert not gate.step(1.1)
    zeros = [gate.step(1.3 + 0.05 * i) for i in range(10)]
    assert zeros == [True] * 3 + [False] * 7


def test_gate_lock_rearms_zero_burst():
    gate = SpeedGate()
    gate.set_lock('a', True)
    assert [gate.step(0.05 * i) for i in range(5)] == [True] * 3 + [False] * 2
