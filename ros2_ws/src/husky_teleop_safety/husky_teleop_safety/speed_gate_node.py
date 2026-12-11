"""
AI speed gate node.

/cmd_vel_mux (twist_mux output) x /ai/speed_scale -> /husky/cmd_vel (to the ROS1 bridge).
Engaged stop/link locks force zero output here too, independent of twist_mux.
"""

import time

from geometry_msgs.msg import Twist
import rclpy
from rclpy.node import Node
from std_msgs.msg import Bool, Float32

from .gate import GateParams, SpeedGate


class SpeedGateNode(Node):
    """ROS wrapper around gate.SpeedGate."""

    def __init__(self):
        super().__init__('speed_gate')
        d = GateParams()
        self.gate = SpeedGate(GateParams(
            enabled=bool(self.declare_parameter('enabled', d.enabled).value),
            scale_timeout_s=float(
                self.declare_parameter('scale_timeout_s', d.scale_timeout_s).value),
            scale_rise_per_s=float(
                self.declare_parameter('scale_rise_per_s', d.scale_rise_per_s).value),
            input_timeout_s=float(
                self.declare_parameter('input_timeout_s', d.input_timeout_s).value),
            zero_burst=int(self.declare_parameter('zero_burst', d.zero_burst).value),
        ))
        input_topic = self.declare_parameter('input_topic', '/cmd_vel_mux').value
        # TODO(robot): set to the ROS 2 topic the ROS1 bridge forwards to the Husky base.
        output_topic = self.declare_parameter('output_topic', '/husky/cmd_vel').value
        scale_topic = self.declare_parameter('scale_topic', '/ai/speed_scale').value
        lock_topics = list(self.declare_parameter(
            'lock_topics', ['/safety/lock/stop', '/safety/lock/link']).value)
        rate = float(self.declare_parameter('rate_hz', 20.0).value)

        self.pub = self.create_publisher(Twist, output_topic, 10)
        self.create_subscription(Twist, input_topic, self._on_cmd, 10)
        self.create_subscription(Float32, scale_topic, self._on_scale, 10)
        for topic in lock_topics:
            self.create_subscription(Bool, topic, lambda m, t=topic: self._on_lock(t, m), 10)
        self.create_timer(1.0 / rate, self._on_timer)
        if self.gate.params.enabled:
            ai = f'ENABLED (fail-safe: scale 0 without {scale_topic})'
        else:
            ai = 'disabled'
        self.get_logger().info(f'speed gate: {input_topic} -> {output_topic}, AI scaling {ai}')

    def _on_cmd(self, msg: Twist) -> None:
        lin, ang = self.gate.on_cmd(msg.linear.x, msg.angular.z, time.monotonic())
        self._send(lin, ang)

    def _on_scale(self, msg: Float32) -> None:
        self.gate.on_scale(msg.data, time.monotonic())

    def _on_lock(self, topic: str, msg: Bool) -> None:
        was = self.gate.locked()
        self.gate.set_lock(topic, msg.data)
        if self.gate.locked() and not was:
            self._send(0.0, 0.0)  # immediate zero, do not wait for the timer

    def _on_timer(self) -> None:
        if self.gate.step(time.monotonic()):
            self._send(0.0, 0.0)

    def _send(self, lin: float, ang: float) -> None:
        out = Twist()
        out.linear.x = float(lin)
        out.angular.z = float(ang)
        self.pub.publish(out)


def main(args=None):
    """Entry point."""
    rclpy.init(args=args)
    node = SpeedGateNode()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.try_shutdown()
