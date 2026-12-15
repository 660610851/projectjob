"""
ROS-free topic table of the relay (config/topics.yaml), loaded and checked at start-up.

Safety rules enforced here (docs/ros1-bridge.md section 3):
- Only geometry_msgs Twist goes to the Husky, and only through the stale-command buffer.
- ROS 2 /cmd_vel is never bridged (the dashboard's zero twist on STOP must not bypass the
  mini PC safety chain).
- A ROS1 topic is never both sent and received (no loops).
"""

from dataclasses import dataclass
from typing import Any, Dict, List

FORBIDDEN_ROS2_TO_HUSKY = ('/cmd_vel',)
TWIST_ROS1 = 'geometry_msgs/Twist'
TWIST_ROS2 = 'geometry_msgs/msg/Twist'


@dataclass(frozen=True)
class FromHusky:
    """A ROS1 topic on the Husky republished on ROS 2."""

    ros1_topic: str
    ros1_type: str
    ros2_topic: str
    ros2_type: str
    throttle_ms: int = 0


@dataclass(frozen=True)
class ToHusky:
    """A ROS 2 velocity topic forwarded to a ROS1 topic on the Husky."""

    ros2_topic: str
    ros1_topic: str
    ros2_type: str = TWIST_ROS2
    ros1_type: str = TWIST_ROS1


@dataclass(frozen=True)
class TopicTable:
    """All bridged topics."""

    from_husky: List[FromHusky]
    to_husky: List[ToHusky]


def _topic(entry: Dict[str, Any], key: str) -> str:
    value = entry.get(key)
    if not isinstance(value, str) or not value.startswith('/') or ' ' in value:
        raise ValueError(f'{key} must be an absolute topic name, got {value!r}')
    return value


def _type(entry: Dict[str, Any], key: str, ros2: bool) -> str:
    value = entry.get(key)
    parts = value.split('/') if isinstance(value, str) else []
    ok = (len(parts) == 3 and parts[1] == 'msg') if ros2 else len(parts) == 2
    if not ok or not all(parts):
        form = 'pkg/msg/Type' if ros2 else 'pkg/Type'
        raise ValueError(f'{key} must look like {form}, got {value!r}')
    return value


def parse_topic_table(data: Dict[str, Any]) -> TopicTable:
    """Validate the parsed topics.yaml content and return the table."""
    if not isinstance(data, dict):
        raise ValueError('topics file must be a mapping with from_husky and to_husky')
    from_husky = []
    for entry in data.get('from_husky') or []:
        if not isinstance(entry, dict):
            raise ValueError(f'from_husky entries must be mappings, got {entry!r}')
        if not entry.get('enabled', True):
            continue
        throttle = entry.get('throttle_ms', 0)
        if not isinstance(throttle, int) or throttle < 0:
            raise ValueError(f'throttle_ms must be an integer >= 0, got {throttle!r}')
        from_husky.append(FromHusky(
            ros1_topic=_topic(entry, 'ros1_topic'), ros1_type=_type(entry, 'ros1_type', False),
            ros2_topic=_topic(entry, 'ros2_topic'), ros2_type=_type(entry, 'ros2_type', True),
            throttle_ms=throttle))
    to_husky = []
    for entry in data.get('to_husky') or []:
        if not isinstance(entry, dict):
            raise ValueError(f'to_husky entries must be mappings, got {entry!r}')
        if not entry.get('enabled', True):
            continue
        item = ToHusky(ros2_topic=_topic(entry, 'ros2_topic'),
                       ros1_topic=_topic(entry, 'ros1_topic'),
                       ros2_type=entry.get('ros2_type', TWIST_ROS2),
                       ros1_type=entry.get('ros1_type', TWIST_ROS1))
        if item.ros2_type != TWIST_ROS2 or item.ros1_type != TWIST_ROS1:
            raise ValueError('to_husky supports geometry_msgs Twist only')
        if item.ros2_topic in FORBIDDEN_ROS2_TO_HUSKY:
            raise ValueError(f'{item.ros2_topic} must never be bridged to the Husky')
        to_husky.append(item)
    if len(to_husky) > 1:
        raise ValueError('at most one to_husky entry (one velocity command source)')
    sent = {t.ros1_topic for t in to_husky}
    received = {f.ros1_topic for f in from_husky}
    if sent & received:
        raise ValueError(f'ROS1 topics both sent and received: {sorted(sent & received)}')
    ros2_out = [f.ros2_topic for f in from_husky]
    if len(set(ros2_out)) != len(ros2_out):
        raise ValueError('duplicate ros2_topic in from_husky')
    if set(ros2_out) & {t.ros2_topic for t in to_husky}:
        raise ValueError('a ROS 2 topic cannot be both published and forwarded')
    return TopicTable(from_husky=from_husky, to_husky=to_husky)


def load_topic_table(path: str) -> TopicTable:
    """Load and validate a topics.yaml file."""
    import yaml  # python3-yaml; imported here so the rest of the module needs nothing
    with open(path, 'r', encoding='utf-8') as f:
        return parse_topic_table(yaml.safe_load(f))
