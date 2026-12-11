"""
ROS-free teleop limiter: mode gate, speed clamps, accel/decel ramps, command timeout.

The ROS node (teleop_limiter_node.py) feeds messages and a clock into TeleopLimiter
and publishes whatever step() returns. Everything here is plain Python so it can be
unit tested without ROS.
"""

from dataclasses import dataclass
import math
from typing import Dict, Optional

# Absolute caps. Parameters above these are clamped down (with a warning) so a typo in
# a YAML file can never make the robot faster than this.
HARD_MAX_LINEAR = 1.0  # m/s
HARD_MAX_ANGULAR = 1.5  # rad/s

MODE_AUTO = 'auto'
MODE_MANUAL = 'manual'
MODE_UNKNOWN = 'unknown'
VALID_MODES = (MODE_AUTO, MODE_MANUAL)

# Lock names in twist_mux priority order (highest first).
LOCK_ORDER = ('stop', 'link', 'estop')

# Values of the "limited_by" field in /teleop/state.
LIMIT_NONE = 'none'
LIMIT_LOCK = 'lock'
LIMIT_MODE = 'mode'
LIMIT_TIMEOUT = 'timeout'
LIMIT_SPEED = 'speed_limit'
LIMIT_ACCEL = 'accel'
LIMIT_REARM = 'rearm'


@dataclass
class TeleopLimits:
    """Limits and timeouts of the teleop limiter (all SI units)."""

    max_linear: float = 0.5
    max_angular: float = 1.0
    accel_linear: float = 0.5
    decel_linear: float = 1.0
    accel_angular: float = 1.5
    decel_angular: float = 3.0
    cmd_timeout_s: float = 0.5
    mode_timeout_s: float = 3.0
    zero_burst: int = 3
    max_dt_s: float = 0.2


def sanitize_limits(limits: TeleopLimits):
    """Return (safe_limits, warnings). Clamps speeds to the hard caps, rejects bad values."""
    warnings = []
    lim = TeleopLimits(**vars(limits))
    for name, cap in (('max_linear', HARD_MAX_LINEAR), ('max_angular', HARD_MAX_ANGULAR)):
        value = getattr(lim, name)
        if not math.isfinite(value) or value < 0.0:
            warnings.append(f'{name}={value} is invalid, using 0.0 (teleop disabled on this axis)')
            value = 0.0
        if value > cap:
            warnings.append(f'{name}={value} above hard cap {cap}, clamped')
            value = cap
        setattr(lim, name, value)
    for name in ('accel_linear', 'decel_linear', 'accel_angular', 'decel_angular',
                 'cmd_timeout_s', 'mode_timeout_s', 'max_dt_s'):
        value = getattr(lim, name)
        if not math.isfinite(value) or value <= 0.0:
            raise ValueError(f'{name} must be a positive number, got {value}')
    if lim.zero_burst < 1:
        raise ValueError(f'zero_burst must be >= 1, got {lim.zero_burst}')
    return lim, warnings


def clamp(value: float, limit: float) -> float:
    """Clamp value to [-limit, limit]. NaN and inf become 0.0 (never trust input)."""
    if not math.isfinite(value):
        return 0.0
    return max(-limit, min(limit, value))


def ramp(current: float, target: float, accel: float, decel: float, dt: float) -> float:
    """
    Move current towards target with a rate limit.

    Speeding up (same direction, larger magnitude) uses accel; slowing down or reversing
    uses decel. A reversal first stops at zero in this step.
    """
    if dt <= 0.0 or current == target:
        return current if dt <= 0.0 else target
    reversing = current != 0.0 and target != 0.0 and (current > 0.0) != (target > 0.0)
    if reversing:
        step = decel * dt
        if abs(current) <= step:
            return 0.0
        return current - math.copysign(step, current)
    speeding_up = abs(target) > abs(current)
    step = (accel if speeding_up else decel) * dt
    if abs(target - current) <= step:
        return target
    return current + math.copysign(step, target - current)


def normalize_mode(value: str) -> Optional[str]:
    """Return 'auto' or 'manual' for a mode string, or None if it is not valid."""
    mode = str(value).strip().lower()
    return mode if mode in VALID_MODES else None


@dataclass
class StepResult:
    """Output of one limiter step."""

    publish: bool
    linear: float
    angular: float


class TeleopLimiter:
    """State of the teleop limiter. Times are seconds from any monotonic clock."""

    def __init__(self, limits: TeleopLimits = TeleopLimits()):
        self.limits, self.warnings = sanitize_limits(limits)
        self._mode: Optional[str] = None
        self._mode_stamp: Optional[float] = None
        self._target_lin = 0.0
        self._target_ang = 0.0
        self._target_clamped = False
        # Re-arm: after a lock or on entering manual, drive keys must be released (zero
        # command or timeout) before a new command is accepted. Stops a held key from
        # moving the robot the moment STOP is cleared.
        self._rearm = False
        self._cmd_stamp: Optional[float] = None
        self._locks: Dict[str, bool] = {name: False for name in LOCK_ORDER}
        self._out_lin = 0.0
        self._out_ang = 0.0
        self._last_step: Optional[float] = None
        # Start "already sent": nothing is published at startup.
        self._zeros_sent = self.limits.zero_burst
        self._limited_by = LIMIT_NONE

    # --- inputs -----------------------------------------------------------------------
    def on_mode(self, value: str, now: float) -> bool:
        """Handle a /dashboard/mode message. Returns False if the value was invalid."""
        mode = normalize_mode(value)
        if mode is None:
            return False
        if (mode == MODE_MANUAL and self.effective_mode(now) != MODE_MANUAL
                and self.cmd_fresh(now)):
            self._rearm = True
        self._mode = mode
        self._mode_stamp = now
        return True

    def on_cmd(self, linear: float, angular: float, now: float) -> None:
        """Handle a /dashboard/teleop/cmd_vel message (linear.x, angular.z)."""
        lin = clamp(linear, self.limits.max_linear)
        ang = clamp(angular, self.limits.max_angular)
        self._target_clamped = (
            (math.isfinite(linear) and abs(linear) > self.limits.max_linear)
            or (math.isfinite(angular) and abs(angular) > self.limits.max_angular))
        self._target_lin, self._target_ang = lin, ang
        self._cmd_stamp = now
        if lin == 0.0 and ang == 0.0:
            self._rearm = False

    def set_lock(self, name: str, engaged: bool) -> None:
        """Set a lock (stop, link, estop). Unknown names raise KeyError."""
        if name not in self._locks:
            raise KeyError(name)
        self._locks[name] = bool(engaged)

    # --- derived state ----------------------------------------------------------------
    def effective_mode(self, now: float) -> str:
        """Mode, or 'unknown' if none received or the last one is older than mode_timeout_s."""
        if self._mode is None or self._mode_stamp is None:
            return MODE_UNKNOWN
        if now - self._mode_stamp > self.limits.mode_timeout_s:
            return MODE_UNKNOWN
        return self._mode

    def active_lock(self) -> Optional[str]:
        """Highest-priority engaged lock, or None."""
        for name in LOCK_ORDER:
            if self._locks[name]:
                return name
        return None

    def cmd_fresh(self, now: float) -> bool:
        """Return True if a teleop command arrived within cmd_timeout_s."""
        return self._cmd_stamp is not None and now - self._cmd_stamp <= self.limits.cmd_timeout_s

    def moving(self) -> bool:
        """Return True if the limiter output is non-zero."""
        return self._out_lin != 0.0 or self._out_ang != 0.0

    # --- main step --------------------------------------------------------------------
    def step(self, now: float) -> StepResult:
        """Advance the limiter to time now and return what to publish."""
        lim = self.limits
        dt = 0.0 if self._last_step is None else min(max(now - self._last_step, 0.0), lim.max_dt_s)
        self._last_step = now

        lock = self.active_lock()
        mode = self.effective_mode(now)
        fresh = self.cmd_fresh(now)

        if lock is not None:
            # A lock means twist_mux already blocks us; reset to zero so nothing jumps
            # when the lock is released.
            if self.moving():
                self._zeros_sent = 0
            self._out_lin = self._out_ang = 0.0
            self._limited_by = LIMIT_LOCK
            self._rearm = True
        else:
            if mode != MODE_MANUAL:
                target_lin = target_ang = 0.0
                self._limited_by = LIMIT_MODE if (self.moving() or fresh) else LIMIT_NONE
            elif not fresh:
                self._rearm = False
                target_lin = target_ang = 0.0
                self._limited_by = LIMIT_TIMEOUT if self.moving() else LIMIT_NONE
            elif self._rearm:
                target_lin = target_ang = 0.0
                self._limited_by = LIMIT_REARM
            else:
                target_lin, target_ang = self._target_lin, self._target_ang
                self._limited_by = LIMIT_SPEED if self._target_clamped else LIMIT_NONE
            self._out_lin = ramp(self._out_lin, target_lin, lim.accel_linear, lim.decel_linear, dt)
            self._out_ang = ramp(self._out_ang, target_ang, lim.accel_angular,
                                 lim.decel_angular, dt)
            if self._limited_by == LIMIT_NONE and (
                    self._out_lin != target_lin or self._out_ang != target_ang):
                self._limited_by = LIMIT_ACCEL

        if self.moving():
            self._zeros_sent = 0
            return StepResult(True, self._out_lin, self._out_ang)
        if self._zeros_sent < lim.zero_burst:
            self._zeros_sent += 1
            return StepResult(True, 0.0, 0.0)
        return StepResult(False, 0.0, 0.0)

    def state(self, now: float) -> dict:
        """Content of the /teleop/state JSON message."""
        lock = self.active_lock()
        mode = self.effective_mode(now)
        active = (lock is None and mode == MODE_MANUAL and self._limited_by != LIMIT_REARM
                  and (self.moving() or self.cmd_fresh(now)))
        return {
            'mode': mode,
            'active': active,
            'limited_by': self._limited_by,
            'max_linear': self.limits.max_linear,
            'max_angular': self.limits.max_angular,
            'lock': lock if lock is not None else 'none',
            'linear': round(self._out_lin, 3),
            'angular': round(self._out_ang, 3),
        }
