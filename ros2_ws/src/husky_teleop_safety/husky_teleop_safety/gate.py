"""
ROS-free AI speed gate: scales the twist_mux output by /ai/speed_scale.

Sits after twist_mux, so it applies to Nav2 and teleop alike (an AI person-stop also
stops manual driving). It can only make the robot slower:
- enabled = False: scale is always 1.0 (until the perception/decision nodes exist).
- enabled = True: scale from /ai/speed_scale, clamped to [0, 1]; no message for
  scale_timeout_s means 0 (fail-safe). Decreases apply at once, increases are rate
  limited (scale_rise_per_s) so a "clear" does not cause a step in speed.
- Any engaged lock (stop/link) forces zero output immediately, independent of twist_mux.
- No input for input_timeout_s: a short burst of zero twists, then silence.
"""

from dataclasses import dataclass
import math
from typing import Dict, Optional, Tuple


@dataclass
class GateParams:
    """Parameters of the speed gate."""

    enabled: bool = False
    scale_timeout_s: float = 1.0
    scale_rise_per_s: float = 0.5
    input_timeout_s: float = 0.25
    zero_burst: int = 3


class SpeedGate:
    """Speed gate state. Times in seconds (monotonic)."""

    def __init__(self, params: GateParams = GateParams()):
        for name in ('scale_timeout_s', 'scale_rise_per_s', 'input_timeout_s'):
            if not getattr(params, name) > 0.0:
                raise ValueError(f'{name} must be > 0')
        if params.zero_burst < 1:
            raise ValueError('zero_burst must be >= 1')
        self.params = params
        self._scale_target = 0.0
        self._scale_stamp: Optional[float] = None
        self._scale = 0.0
        self._scale_update: Optional[float] = None
        self._input_stamp: Optional[float] = None
        self._zeros_sent = params.zero_burst
        self._locks: Dict[str, bool] = {}

    def on_scale(self, value: float, now: float) -> None:
        """Handle /ai/speed_scale."""
        self._update_scale(now)
        self._scale_target = max(0.0, min(1.0, value)) if math.isfinite(value) else 0.0
        self._scale_stamp = now
        if self._scale_target < self._scale:
            self._scale = self._scale_target

    def set_lock(self, name: str, engaged: bool) -> None:
        """Set a lock by name (any name). Engaging a lock re-arms the zero burst."""
        if engaged and not self._locks.get(name, False):
            self._zeros_sent = 0
        self._locks[name] = bool(engaged)

    def locked(self) -> bool:
        """Return True if any lock is engaged."""
        return any(self._locks.values())

    def scale(self, now: float) -> float:
        """Scale applied at time now."""
        self._update_scale(now)
        return self._scale

    def _update_scale(self, now: float) -> None:
        p = self.params
        if not p.enabled:
            self._scale = 1.0
            self._scale_update = now
            return
        if self._scale_stamp is None or now - self._scale_stamp > p.scale_timeout_s:
            target = 0.0
        else:
            target = self._scale_target
        if target <= self._scale:
            self._scale = target
        else:
            dt = 0.0 if self._scale_update is None else max(now - self._scale_update, 0.0)
            self._scale = min(target, self._scale + p.scale_rise_per_s * dt)
        self._scale_update = now

    def on_cmd(self, linear: float, angular: float, now: float) -> Tuple[float, float]:
        """Handle a twist from twist_mux; return the twist to publish."""
        self._input_stamp = now
        self._zeros_sent = 0
        if self.locked():
            return 0.0, 0.0
        lin = linear if math.isfinite(linear) else 0.0
        ang = angular if math.isfinite(angular) else 0.0
        s = self.scale(now)
        return lin * s, ang * s

    def step(self, now: float) -> bool:
        """Call periodically. Returns True if a zero twist should be published now."""
        self._update_scale(now)
        stale = self._input_stamp is None or now - self._input_stamp > self.params.input_timeout_s
        if self.locked() or stale:
            if self._zeros_sent < self.params.zero_burst:
                self._zeros_sent += 1
                return True
        return False
