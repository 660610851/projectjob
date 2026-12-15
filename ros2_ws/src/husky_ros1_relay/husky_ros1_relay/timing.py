"""
ROS-free timing helpers of the relay: the latest-only command buffer and reconnect backoff.

LatestCommand implements the stale-command rule of docs/ros1-bridge.md: the relay keeps at
most one velocity command, sends it once, and drops it if it is older than max_age_s by the
time the link can send it. It never re-sends or holds the last command, so after a stall or
a reconnect nothing old reaches the Husky. Times are seconds (monotonic clock).
"""

from typing import Any, Optional


class LatestCommand:
    """Latest-only, send-once command buffer with an age limit. Not thread safe."""

    def __init__(self, max_age_s: float):
        if not max_age_s > 0.0:
            raise ValueError('max_age_s must be > 0')
        self.max_age_s = max_age_s
        self._cmd: Optional[Any] = None
        self._stamp = 0.0
        self.dropped_stale = 0
        self.dropped_replaced = 0

    def put(self, cmd: Any, now: float) -> None:
        """Store a new command, replacing an unsent one."""
        if self._cmd is not None:
            self.dropped_replaced += 1
        self._cmd = cmd
        self._stamp = now

    def pending(self) -> bool:
        """Return True if a command is waiting (fresh or not)."""
        return self._cmd is not None

    def take(self, now: float) -> Optional[Any]:
        """Return the command if fresh, else None. Either way the buffer is emptied."""
        cmd, self._cmd = self._cmd, None
        if cmd is None:
            return None
        if now - self._stamp > self.max_age_s or now < self._stamp:
            self.dropped_stale += 1
            return None
        return cmd

    def clear(self) -> None:
        """Forget any unsent command (on disconnect)."""
        self._cmd = None


class Backoff:
    """Exponential reconnect delay: initial, initial*factor, ... capped at maximum."""

    def __init__(self, initial_s: float = 1.0, maximum_s: float = 5.0, factor: float = 2.0):
        if not initial_s > 0.0:
            raise ValueError('initial_s must be > 0')
        if maximum_s < initial_s:
            raise ValueError('maximum_s must be >= initial_s')
        if factor < 1.0:
            raise ValueError('factor must be >= 1')
        self.initial_s = initial_s
        self.maximum_s = maximum_s
        self.factor = factor
        self._next = initial_s

    def next_delay(self) -> float:
        """Delay before the next attempt; grows for the attempt after."""
        delay = self._next
        self._next = min(self.maximum_s, self._next * self.factor)
        return delay

    def reset(self) -> None:
        """Call after a successful connection."""
        self._next = self.initial_s
