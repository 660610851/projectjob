"""
ROS-free state machine of the safety locks published by the link watchdog node.

Locks (all std_msgs/Bool for twist_mux, true = engaged):
- stop:   latched by /dashboard/stop. Cleared only by /dashboard/resume, a real mode
          change (auto <-> manual) or a mission start/resume command.
- link:   engaged while no /dashboard/heartbeat for heartbeat_timeout_s (and, by default,
          from startup until the first heartbeat). Released automatically when
          heartbeats return.
- manual: engaged while the last received mode is "manual". Blocks the navigation
          input of twist_mux so Nav2 can never drive while the operator is in Manual,
          even before the mission node exists.
"""

from dataclasses import dataclass
from typing import List, Optional

from .limiter import MODE_MANUAL, normalize_mode

MISSION_CLEAR_CMDS = ('start', 'resume')


@dataclass
class LockParams:
    """Parameters of the lock state machine."""

    heartbeat_timeout_s: float = 1.5
    lock_until_first_heartbeat: bool = True
    clear_stop_on_mode_change: bool = True
    clear_stop_on_mission_start: bool = True


class SafetyLocks:
    """Stop latch, link watchdog and manual-mode lock. Times in seconds (monotonic)."""

    def __init__(self, params: LockParams = LockParams()):
        if not params.heartbeat_timeout_s > 0.0:
            raise ValueError('heartbeat_timeout_s must be > 0')
        self.params = params
        self._last_heartbeat: Optional[float] = None
        self._stop = False
        self._link = params.lock_until_first_heartbeat
        self._mode: Optional[str] = None
        self._events: List[str] = []

    # --- inputs -----------------------------------------------------------------------
    def on_heartbeat(self, now: float) -> None:
        """Handle /dashboard/heartbeat."""
        self._last_heartbeat = now
        self.update(now)

    def on_stop(self) -> None:
        """Handle /dashboard/stop: latch the stop lock."""
        if not self._stop:
            self._events.append('stop lock ENGAGED (dashboard STOP)')
        self._stop = True

    def on_resume(self) -> None:
        """Handle /dashboard/resume: clear the stop latch."""
        self._clear_stop('dashboard resume')

    def on_mode(self, value: str) -> bool:
        """Handle /dashboard/mode. Returns False if the value is invalid (ignored)."""
        mode = normalize_mode(value)
        if mode is None:
            return False
        if self._mode is not None and mode != self._mode:
            self._events.append(f'mode changed {self._mode} -> {mode}')
            if self.params.clear_stop_on_mode_change:
                self._clear_stop(f'mode change to {mode}')
        self._mode = mode
        return True

    def on_mission_cmd(self, cmd: str) -> None:
        """Handle the "cmd" field of /dashboard/mission_cmd."""
        if self.params.clear_stop_on_mission_start and cmd in MISSION_CLEAR_CMDS:
            self._clear_stop(f'mission {cmd}')

    def _clear_stop(self, reason: str) -> None:
        if self._stop:
            self._events.append(f'stop lock released ({reason})')
        self._stop = False

    # --- evaluation -------------------------------------------------------------------
    def update(self, now: float) -> None:
        """Re-evaluate the link lock at time now."""
        if self._last_heartbeat is None:
            link = self.params.lock_until_first_heartbeat
        else:
            link = now - self._last_heartbeat > self.params.heartbeat_timeout_s
        if link != self._link:
            if link:
                self._events.append(
                    f'link lock ENGAGED (no heartbeat for > {self.params.heartbeat_timeout_s} s)')
            else:
                self._events.append('link lock released (heartbeat back)')
        self._link = link

    def pop_events(self) -> List[str]:
        """Return and clear the transition log since the last call."""
        events, self._events = self._events, []
        return events

    @property
    def stop_locked(self) -> bool:
        """Stop latch engaged."""
        return self._stop

    @property
    def link_locked(self) -> bool:
        """Link watchdog lock engaged."""
        return self._link

    @property
    def manual_locked(self) -> bool:
        """Navigation blocked because the operator is in Manual mode."""
        return self._mode == MODE_MANUAL

    def heartbeat_age(self, now: float) -> Optional[float]:
        """Seconds since the last heartbeat, or None if none yet."""
        return None if self._last_heartbeat is None else now - self._last_heartbeat
