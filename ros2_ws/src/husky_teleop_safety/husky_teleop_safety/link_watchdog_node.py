"""
Link watchdog node: publishes the twist_mux safety locks.

Publishes std_msgs/Bool at publish_rate_hz on (true = engaged):
  /safety/lock/stop    latched by /dashboard/stop, cleared by /dashboard/resume,
                       a mode change or a mission start/resume
  /safety/lock/link    no /dashboard/heartbeat for heartbeat_timeout_s
  /safety/lock/manual  last /dashboard/mode was "manual" (blocks navigation)
The stop and link locks are published continuously; twist_mux treats them as engaged
if they stop arriving (lock timeout), so a crash of this node stops the robot.
"""

import json
import time

import rclpy
from rclpy.node import Node
from std_msgs.msg import Bool, Empty, String

from .locks import LockParams, SafetyLocks


class LinkWatchdogNode(Node):
    """ROS wrapper around locks.SafetyLocks."""

    def __init__(self):
        super().__init__('link_watchdog')
        d = LockParams()
        self.locks = SafetyLocks(LockParams(
            heartbeat_timeout_s=float(
                self.declare_parameter('heartbeat_timeout_s', d.heartbeat_timeout_s).value),
            lock_until_first_heartbeat=bool(self.declare_parameter(
                'lock_until_first_heartbeat', d.lock_until_first_heartbeat).value),
            clear_stop_on_mode_change=bool(self.declare_parameter(
                'clear_stop_on_mode_change', d.clear_stop_on_mode_change).value),
            clear_stop_on_mission_start=bool(self.declare_parameter(
                'clear_stop_on_mission_start', d.clear_stop_on_mission_start).value),
        ))
        rate = float(self.declare_parameter('publish_rate_hz', 10.0).value)
        prefix = self.declare_parameter('lock_topic_prefix', '/safety/lock/').value

        self.pub_stop = self.create_publisher(Bool, prefix + 'stop', 10)
        self.pub_link = self.create_publisher(Bool, prefix + 'link', 10)
        self.pub_manual = self.create_publisher(Bool, prefix + 'manual', 10)
        self.create_subscription(Empty, '/dashboard/heartbeat', self._on_heartbeat, 10)
        self.create_subscription(Empty, '/dashboard/stop', self._on_stop, 10)
        self.create_subscription(Empty, '/dashboard/resume', self._on_resume, 10)
        self.create_subscription(String, '/dashboard/mode', self._on_mode, 10)
        self.create_subscription(String, '/dashboard/mission_cmd', self._on_mission_cmd, 10)
        self.create_timer(1.0 / rate, self._on_timer)
        self.get_logger().info(
            f'link watchdog: heartbeat timeout {self.locks.params.heartbeat_timeout_s} s')

    def _on_heartbeat(self, _msg: Empty) -> None:
        self.locks.on_heartbeat(time.monotonic())
        self._log_events()

    def _on_stop(self, _msg: Empty) -> None:
        self.locks.on_stop()
        self._publish()  # do not wait for the timer
        self._log_events()

    def _on_resume(self, _msg: Empty) -> None:
        self.locks.on_resume()
        self._log_events()

    def _on_mode(self, msg: String) -> None:
        if not self.locks.on_mode(msg.data):
            self.get_logger().warning(f'ignoring invalid mode {msg.data!r}', once=True)
        self._log_events()

    def _on_mission_cmd(self, msg: String) -> None:
        try:
            cmd = json.loads(msg.data).get('cmd', '')
        except (ValueError, AttributeError):
            return
        self.locks.on_mission_cmd(str(cmd))
        self._log_events()

    def _on_timer(self) -> None:
        self.locks.update(time.monotonic())
        self._log_events()
        self._publish()

    def _publish(self) -> None:
        self.pub_stop.publish(Bool(data=self.locks.stop_locked))
        self.pub_link.publish(Bool(data=self.locks.link_locked))
        self.pub_manual.publish(Bool(data=self.locks.manual_locked))

    def _log_events(self) -> None:
        for event in self.locks.pop_events():
            if 'ENGAGED' in event:
                self.get_logger().warning(event)
            else:
                self.get_logger().info(event)


def main(args=None):
    """Entry point."""
    rclpy.init(args=args)
    node = LinkWatchdogNode()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.try_shutdown()
