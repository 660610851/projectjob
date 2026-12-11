"""Unit tests for the ROS-free teleop limiter."""

import math

from husky_teleop_safety.limiter import (
    clamp, HARD_MAX_ANGULAR, HARD_MAX_LINEAR, ramp, sanitize_limits, TeleopLimiter,
    TeleopLimits)
import pytest

DT = 0.05  # 20 Hz


def run(lim, t0, t1, cmd=None, mode='manual', mode_every=1.0):
    """Step the limiter from t0 to t1 at 20 Hz, optionally sending a command each step."""
    t = t0
    results = []
    next_mode = t0
    while t < t1 - 1e-9:
        if mode is not None and t >= next_mode:
            lim.on_mode(mode, t)
            next_mode = t + mode_every
        if cmd is not None:
            lim.on_cmd(cmd[0], cmd[1], t)
        results.append((t, lim.step(t)))
        t += DT
    return results


def test_clamp_handles_nan_and_inf():
    assert clamp(float('nan'), 1.0) == 0.0
    assert clamp(float('inf'), 1.0) == 0.0
    assert clamp(2.0, 1.0) == 1.0
    assert clamp(-2.0, 1.0) == -1.0


def test_ramp_accel_decel_and_reverse():
    assert ramp(0.0, 1.0, 0.5, 1.0, 0.1) == pytest.approx(0.05)
    assert ramp(0.5, 0.0, 0.5, 1.0, 0.1) == pytest.approx(0.4)
    assert ramp(0.03, 0.0, 0.5, 1.0, 0.1) == 0.0
    # reversing first slows with decel and stops at zero
    assert ramp(0.05, -0.5, 0.5, 1.0, 0.1) == 0.0
    assert ramp(0.3, -0.5, 0.5, 1.0, 0.1) == pytest.approx(0.2)
    assert ramp(-0.3, -0.5, 0.5, 1.0, 0.1) == pytest.approx(-0.35)


def test_hard_caps_and_invalid_params():
    lim, warnings = sanitize_limits(TeleopLimits(max_linear=5.0, max_angular=9.0))
    assert lim.max_linear == HARD_MAX_LINEAR
    assert lim.max_angular == HARD_MAX_ANGULAR
    assert len(warnings) == 2
    with pytest.raises(ValueError):
        sanitize_limits(TeleopLimits(decel_linear=0.0))
    with pytest.raises(ValueError):
        sanitize_limits(TeleopLimits(cmd_timeout_s=float('nan')))


def test_nothing_published_at_startup_or_when_idle():
    lim = TeleopLimiter()
    assert all(not r.publish for _, r in run(lim, 0.0, 2.0))


def test_auto_mode_blocks_teleop():
    lim = TeleopLimiter()
    results = run(lim, 0.0, 1.0, cmd=(0.5, 0.0), mode='auto')
    assert all(not r.publish for _, r in results)
    assert lim.state(1.0)['limited_by'] == 'mode'
    assert lim.state(1.0)['active'] is False


def test_no_mode_received_blocks_teleop():
    lim = TeleopLimiter()
    results = run(lim, 0.0, 1.0, cmd=(0.5, 0.0), mode=None)
    assert all(not r.publish for _, r in results)
    assert lim.state(1.0)['mode'] == 'unknown'


def test_stale_mode_becomes_unknown_and_stops():
    lim = TeleopLimiter()
    lim.on_mode('manual', 0.0)
    for i in range(80):  # 4 s of commands, no mode refresh
        t = i * DT
        lim.on_cmd(0.5, 0.0, t)
        lim.step(t)
    assert lim.effective_mode(4.0) == 'unknown'
    assert not lim.moving()


def test_speed_clamped_and_accel_limited():
    lim = TeleopLimiter()
    results = run(lim, 0.0, 3.0, cmd=(5.0, -5.0))
    lins = [r.linear for _, r in results]
    angs = [r.angular for _, r in results]
    assert max(lins) == pytest.approx(0.5)
    assert min(angs) == pytest.approx(-1.0)
    # never faster than accel_linear (0.5 m/s^2) allows
    for a, b in zip(lins, lins[1:]):
        assert b - a <= 0.5 * DT + 1e-9
    assert lim.state(3.0)['limited_by'] == 'speed_limit'
    assert lim.state(3.0)['active'] is True


def test_nan_command_is_zero():
    lim = TeleopLimiter()
    results = run(lim, 0.0, 1.0, cmd=(float('nan'), float('inf')))
    assert all(r.linear == 0.0 and r.angular == 0.0 for _, r in results)


def test_command_timeout_ramps_to_zero_then_three_zeros_then_silence():
    lim = TeleopLimiter()
    run(lim, 0.0, 2.0, cmd=(0.5, 0.0))
    assert lim.moving()
    # commands stop at t=2.0; mode keeps coming
    results = run(lim, 2.0, 5.0, cmd=None)
    lins = [r.linear for _, r in results if r.publish]
    # still driving at 0.5 until the 0.5 s timeout expires
    first_slow = next(t for t, r in results if r.publish and r.linear < 0.5)
    assert first_slow == pytest.approx(2.5, abs=DT + 1e-6)
    # decel 1.0 m/s^2 from 0.5 -> zero within 0.5 s (+ a step)
    first_zero = next(t for t, r in results if r.publish and r.linear == 0.0)
    assert first_zero <= 2.5 + 0.5 + 2 * DT
    assert lins[-3:] == [0.0, 0.0, 0.0]
    assert sum(1 for x in lins if x == 0.0) == 3
    assert not results[-1][1].publish


def test_release_zero_command_decelerates():
    lim = TeleopLimiter()
    run(lim, 0.0, 2.0, cmd=(0.5, 0.0))
    results = run(lim, 2.0, 3.0, cmd=(0.0, 0.0))
    lins = [r.linear for _, r in results if r.publish]
    for a, b in zip(lins, lins[1:]):
        assert a - b <= 1.0 * DT + 1e-9
    assert lins[-1] == 0.0


def test_switch_to_auto_while_driving_stops():
    lim = TeleopLimiter()
    run(lim, 0.0, 2.0, cmd=(0.5, 0.5))
    lim.on_mode('auto', 2.0)
    run(lim, 2.0, 3.0, cmd=(0.5, 0.5), mode='auto')
    assert not lim.moving()
    assert lim.state(3.0)['active'] is False


@pytest.mark.parametrize('lock', ['stop', 'link', 'estop'])
def test_lock_zeroes_immediately_and_no_jump_on_release(lock):
    lim = TeleopLimiter()
    run(lim, 0.0, 2.0, cmd=(0.5, 0.0))
    lim.set_lock(lock, True)
    r = lim.step(2.0)
    assert r.publish and r.linear == 0.0
    run(lim, 2.05, 3.0, cmd=(0.5, 0.0))
    assert lim.state(3.0)['lock'] == lock
    assert lim.state(3.0)['limited_by'] == 'lock'
    assert not lim.moving()
    lim.set_lock(lock, False)
    r = lim.step(3.0)
    assert r.linear <= 0.5 * DT + 1e-9  # ramps up from zero again, no jump


def test_lock_priority_reported():
    lim = TeleopLimiter()
    lim.set_lock('estop', True)
    lim.set_lock('stop', True)
    assert lim.state(0.0)['lock'] == 'stop'
    with pytest.raises(KeyError):
        lim.set_lock('bogus', True)


def test_invalid_mode_ignored():
    lim = TeleopLimiter()
    assert lim.on_mode(' Manual\n', 0.0)
    assert not lim.on_mode('turbo', 0.1)
    assert lim.effective_mode(0.2) == 'manual'


def test_large_timer_gap_is_capped():
    lim = TeleopLimiter()
    lim.on_mode('manual', 0.0)
    lim.on_cmd(0.5, 0.0, 0.0)
    lim.step(0.0)
    lim.on_mode('manual', 0.4)
    lim.on_cmd(0.5, 0.0, 0.4)
    r = lim.step(0.4)  # 0.4 s gap, capped to max_dt_s 0.2
    assert r.linear == pytest.approx(0.5 * 0.2)


def test_state_json_fields():
    lim = TeleopLimiter()
    state = lim.state(0.0)
    assert set(state) >= {'mode', 'active', 'limited_by', 'max_linear', 'max_angular', 'lock'}
    assert all(not (isinstance(v, float) and math.isnan(v)) for v in state.values())


def test_held_key_after_lock_release_needs_rearm():
    lim = TeleopLimiter()
    run(lim, 0.0, 2.0, cmd=(0.5, 0.0))
    lim.set_lock('stop', True)
    run(lim, 2.0, 3.0, cmd=(0.5, 0.0))
    lim.set_lock('stop', False)
    # key still held: nothing moves
    run(lim, 3.0, 4.0, cmd=(0.5, 0.0))
    assert not lim.moving()
    assert lim.state(4.0)['limited_by'] == 'rearm'
    assert lim.state(4.0)['active'] is False
    # release (zero command) then press again: drives
    lim.on_cmd(0.0, 0.0, 4.0)
    lim.step(4.0)
    run(lim, 4.05, 5.0, cmd=(0.5, 0.0))
    assert lim.moving()


def test_rearm_cleared_by_command_timeout():
    lim = TeleopLimiter()
    lim.set_lock('link', True)
    run(lim, 0.0, 1.0, cmd=(0.5, 0.0))
    lim.set_lock('link', False)
    run(lim, 1.0, 2.0)  # no commands: timeout clears the re-arm
    run(lim, 2.0, 3.0, cmd=(0.5, 0.0))
    assert lim.moving()


def test_entering_manual_with_key_held_needs_rearm():
    lim = TeleopLimiter()
    run(lim, 0.0, 1.0, cmd=(0.5, 0.0), mode='auto')
    run(lim, 1.0, 2.0, cmd=(0.5, 0.0), mode='manual')
    assert not lim.moving()
    assert lim.state(2.0)['limited_by'] == 'rearm'
