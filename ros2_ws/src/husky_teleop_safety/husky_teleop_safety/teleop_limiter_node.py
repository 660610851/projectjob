"""
Teleop limiter node.

/dashboard/teleop/cmd_vel (Twist, from the dashboard over rosbridge)
  -> only in manual mode, clamped, accel/decel ramps, 0.5 s command timeout
  -> /teleop/cmd_vel_safe (Twist, twist_mux input "teleop")
Also publishes /teleop/state (String, JSON) at state_rate_hz for the dashboard.
"""

import json
import time

from geometry_msgs.msg import Twist
import rclpy
from rclpy.node import Node
from std_msgs.msg import Bool, String

from .limiter import LOCK_ORDER, TeleopLimiter, TeleopLimits


class TeleopLimiterNode(Node):
    """ROS wrapper around limiter.TeleopLimiter."""

    def __init__(self):
        super().__init__('teleop_limiter')
        defaults = TeleopLimits()
        p = {
            name: self.declare_parameter(name, getattr(defaults, name)).value
            for name in vars(defaults)
        }
        self.declare_parameter('rate_hz', 20.0)
        self.declare_parameter('state_rate_hz', 5.0)
        self.declare_parameter('input_topic', '/dashboard/teleop/cmd_vel')
        self.declare_parameter('output_topic', '/teleop/cmd_vel_safe')
        self.declare_parameter('state_topic', '/teleop/state')
        self.declare_parameter('mode_topic', '/dashboard/mode')
        self.declare_parameter('lock_topic_prefix', '/safety/lock/')

        self.limiter = TeleopLimiter(TeleopLimits(
            max_linear=float(p['max_linear']), max_angular=float(p['max_angular']),
            accel_linear=float(p['accel_linear']), decel_linear=float(p['decel_linear']),
            accel_angular=float(p['accel_angular']), decel_angular=float(p['decel_angular']),
            cmd_timeout_s=float(p['cmd_timeout_s']), mode_timeout_s=float(p['mode_timeout_s']),
            zero_burst=int(p['zero_burst']), max_dt_s=float(p['max_dt_s'])))
        for w in self.limiter.warnings:
            self.get_logger().warning(w)

        gp = self.get_parameter
        self.pub = self.create_publisher(Twist, gp('output_topic').value, 10)
        self.state_pub = self.create_publisher(String, gp('state_topic').value, 10)
        self.create_subscription(Twist, gp('input_topic').value, self._on_cmd, 10)
        self.create_subscription(String, gp('mode_topic').value, self._on_mode, 10)
        prefix = gp('lock_topic_prefix').value
        for name in LOCK_ORDER:
            self.create_subscription(
                Bool, prefix + name, lambda msg, n=name: self.limiter.set_lock(n, msg.data), 10)
        self.create_timer(1.0 / float(gp('rate_hz').value), self._on_timer)
        self.create_timer(1.0 / float(gp('state_rate_hz').value), self._on_state_timer)
        lim = self.limiter.limits
        self.get_logger().info(
            f'teleop limiter: max {lim.max_linear} m/s, {lim.max_angular} rad/s, '
            f'cmd timeout {lim.cmd_timeout_s} s')

    def _on_cmd(self, msg: Twist) -> None:
        self.limiter.on_cmd(msg.linear.x, msg.angular.z, time.monotonic())

    def _on_mode(self, msg: String) -> None:
        if not self.limiter.on_mode(msg.data, time.monotonic()):
            self.get_logger().warning(f'ignoring invalid mode {msg.data!r}', once=True)

    def _on_timer(self) -> None:
        result = self.limiter.step(time.monotonic())
        if result.publish:
            out = Twist()
            out.linear.x = float(result.linear)
            out.angular.z = float(result.angular)
            self.pub.publish(out)

    def _on_state_timer(self) -> None:
        self.state_pub.publish(String(data=json.dumps(self.limiter.state(time.monotonic()))))


def main(args=None):
    """Entry point."""
    rclpy.init(args=args)
    node = TeleopLimiterNode()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.try_shutdown()
