"""
husky_ros1_relay node: ROS 2 <-> the Husky's ROS1 rosbridge (docs/ros1-bridge.md).

- From the Husky (config/topics.yaml from_husky): /status, /odometry/filtered, /diagnostics
  are subscribed on rosbridge and republished on ROS 2 (/status, /odometry/filtered,
  /husky/diagnostics) with the same field values and stamps.
- To the Husky: /husky/cmd_vel (speed_gate output) -> ROS1 /cmd_vel, each message sent once,
  dropped if older than cmd_max_age_s or if the link is down, clamped to max_linear/max_angular.
- /husky/relay_state (std_msgs/String JSON, state_rate_hz and on every link change).
"""

import json
import os
import signal
import time

from ament_index_python.packages import get_package_share_directory
from geometry_msgs.msg import Twist
import rclpy
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import QoSProfile
from rosidl_runtime_py.set_message import set_message_fields
from rosidl_runtime_py.utilities import get_message
from std_msgs.msg import String

from .client import ClientParams, RosbridgeClient
from .convert import to_ros2_fields, twist_to_ros1
from .topics import load_topic_table

ZERO_TWIST = {'linear': {'x': 0.0, 'y': 0.0, 'z': 0.0},
              'angular': {'x': 0.0, 'y': 0.0, 'z': 0.0}}


class RelayNode(Node):
    """ROS wrapper around client.RosbridgeClient."""

    def __init__(self):
        super().__init__('husky_ros1_relay')
        d = ClientParams()
        params = ClientParams(
            url=str(self.declare_parameter('url', d.url).value),
            connect_timeout_s=self._float('connect_timeout_s', d.connect_timeout_s),
            io_timeout_s=self._float('io_timeout_s', d.io_timeout_s),
            reconnect_initial_s=self._float('reconnect_initial_s', d.reconnect_initial_s),
            reconnect_max_s=self._float('reconnect_max_s', d.reconnect_max_s),
            ping_interval_s=self._float('ping_interval_s', d.ping_interval_s),
            stall_timeout_s=self._float('stall_timeout_s', d.stall_timeout_s),
            cmd_max_age_s=self._float('cmd_max_age_s', d.cmd_max_age_s),
        )
        self.max_linear = min(self._float('max_linear', 1.0), 1.0)    # Husky top speed 1.0 m/s
        self.max_angular = min(self._float('max_angular', 1.5), 2.0)  # hard caps in code
        self.send_zero_on_shutdown = bool(
            self.declare_parameter('send_zero_on_shutdown', True).value)
        topics_file = str(self.declare_parameter('topics_file', '').value) or os.path.join(
            get_package_share_directory('husky_ros1_relay'), 'config', 'topics.yaml')
        state_topic = str(self.declare_parameter('state_topic', '/husky/relay_state').value)
        state_rate = self._float('state_rate_hz', 1.0)

        table = load_topic_table(topics_file)
        self._pubs = {}
        self._types = {}
        for f in table.from_husky:
            msg_type = get_message(f.ros2_type)  # fails at start-up if husky_msgs is not built
            self._types[f.ros1_topic] = msg_type
            self._pubs[f.ros1_topic] = self.create_publisher(msg_type, f.ros2_topic, 10)
        self._state_pub = self.create_publisher(String, state_topic, 10)

        self.client = RosbridgeClient(params, table, self._on_husky_msg, self.get_logger())
        self.client.on_state_change = lambda _c: self._publish_state()
        for t in table.to_husky:
            self.create_subscription(Twist, t.ros2_topic, self._on_cmd, QoSProfile(depth=1))
        self.create_timer(1.0 / state_rate, self._publish_state)

        routes = ', '.join(f'{f.ros1_topic} -> {f.ros2_topic}' for f in table.from_husky)
        cmd = ', '.join(f'{t.ros2_topic} -> {t.ros1_topic}' for t in table.to_husky) or 'none'
        self.get_logger().info(
            f'relay {params.url}: from Husky [{routes}]; to Husky [{cmd}] '
            f'(max {self.max_linear} m/s, {self.max_angular} rad/s, '
            f'commands older than {params.cmd_max_age_s} s dropped)')
        self.client.start()

    def _float(self, name: str, default: float) -> float:
        return float(self.declare_parameter(name, float(default)).value)

    def _on_cmd(self, msg: Twist) -> None:
        cmd = twist_to_ros1((msg.linear.x, msg.linear.y, msg.linear.z),
                            (msg.angular.x, msg.angular.y, msg.angular.z),
                            self.max_linear, self.max_angular)
        self.client.send_cmd(cmd)

    def _on_husky_msg(self, entry, msg: dict) -> None:
        # Called from the relay's io thread. Errors are logged (throttled) by the client.
        out = self._types[entry.ros1_topic]()
        set_message_fields(out, to_ros2_fields(entry.ros2_type, msg))
        self._pubs[entry.ros1_topic].publish(out)

    def _publish_state(self) -> None:
        state = self.client.snapshot()
        state['stamp'] = round(time.time(), 3)
        self._state_pub.publish(String(data=json.dumps(state, separators=(',', ':'))))

    def shutdown(self) -> None:
        """Stop the link; send one zero twist first if connected."""
        self.client.stop(ZERO_TWIST if self.send_zero_on_shutdown else None)


def main(args=None):
    """Entry point."""
    # systemd stops the service with SIGTERM. rclpy's handler shuts the context down and then
    # chains to the previous handler; with the default (terminate) the process would die
    # before the clean-up below. A no-op Python handler makes spin() return instead, so the
    # link is closed and the final zero twist is sent.
    signal.signal(signal.SIGTERM, lambda _signum, _frame: None)
    rclpy.init(args=args)
    node = RelayNode()
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass  # Ctrl+C or systemd stop (SIGTERM)
    finally:
        # Ctrl+C reaches the node twice (terminal and ros2 launch); a second signal must not
        # interrupt the clean-up (it is bounded: a few seconds at most).
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        node.shutdown()
        node.destroy_node()
        rclpy.try_shutdown()
