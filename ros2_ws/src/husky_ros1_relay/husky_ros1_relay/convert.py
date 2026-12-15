"""
ROS-free conversions between rosbridge v2 JSON (ROS1 Noetic side) and ROS 2 field dicts.

Nothing here imports rclpy, so it is unit tested with plain pytest. The node turns the dicts
into ROS 2 messages with rosidl_runtime_py.set_message_fields.

ROS1 -> ROS 2 (what rosbridge on the Husky sends, what the ROS 2 message wants):
- time/duration {"secs", "nsecs"} -> {"sec", "nanosec"}
- std_msgs/Header "seq" is dropped (not in ROS 2)
- null (rosbridge's encoding of NaN/inf in some versions) -> float NaN
- per-type fixes, e.g. diagnostic_msgs/DiagnosticStatus.level: int in ROS1 JSON, a 1-byte
  bytes object in ROS 2 Python.

ROS 2 -> ROS1: only geometry_msgs/Twist (the velocity command). Non-finite values become 0
and every component is clamped to the relay's hard speed caps.
"""

import json
import math
from typing import Any, Callable, Dict, Optional, Sequence

Vec3 = Sequence[float]


# --- rosbridge v2 operations ------------------------------------------------------------
def encode(op: Dict[str, Any]) -> str:
    """Serialize one rosbridge operation (strict JSON: no NaN/inf)."""
    return json.dumps(op, allow_nan=False, separators=(',', ':'))


def advertise_op(topic: str, msg_type: str) -> Dict[str, Any]:
    """Build an 'advertise' operation (ROS1 type name, e.g. 'geometry_msgs/Twist')."""
    return {'op': 'advertise', 'topic': topic, 'type': msg_type}


def subscribe_op(topic: str, msg_type: str, throttle_ms: int = 0,
                 queue_length: int = 1) -> Dict[str, Any]:
    """Build a 'subscribe' operation; throttle_ms is rosbridge's throttle_rate."""
    return {'op': 'subscribe', 'topic': topic, 'type': msg_type,
            'throttle_rate': max(0, int(throttle_ms)), 'queue_length': max(1, int(queue_length))}


def publish_op(topic: str, msg: Dict[str, Any]) -> Dict[str, Any]:
    """Build a 'publish' operation."""
    return {'op': 'publish', 'topic': topic, 'msg': msg}


def parse_incoming(text: str) -> Optional[Dict[str, Any]]:
    """Parse one frame from rosbridge. Returns the operation dict, or None if not usable."""
    try:
        op = json.loads(text)
    except (ValueError, TypeError):
        return None
    if not isinstance(op, dict) or not isinstance(op.get('op'), str):
        return None
    return op


# --- ROS 2 -> ROS1: velocity command ----------------------------------------------------
def _clean(value: float, limit: float) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(v):
        return 0.0
    return max(-limit, min(limit, v))


def twist_to_ros1(linear: Vec3, angular: Vec3, max_linear: float,
                  max_angular: float) -> Dict[str, Any]:
    """
    Build the ROS1 geometry_msgs/Twist dict for rosbridge.

    linear and angular are (x, y, z). Non-finite values become 0.0; linear components are
    clamped to +-max_linear (m/s), angular to +-max_angular (rad/s).
    """
    if not (max_linear >= 0.0 and max_angular >= 0.0):
        raise ValueError('max_linear and max_angular must be >= 0')
    lin = [_clean(v, max_linear) for v in linear]
    ang = [_clean(v, max_angular) for v in angular]
    if len(lin) != 3 or len(ang) != 3:
        raise ValueError('linear and angular must have 3 components')
    return {'linear': {'x': lin[0], 'y': lin[1], 'z': lin[2]},
            'angular': {'x': ang[0], 'y': ang[1], 'z': ang[2]}}


# --- ROS1 -> ROS 2 ----------------------------------------------------------------------
_HEADER_KEYS = {'seq', 'stamp', 'frame_id'}


def ros1_to_ros2_fields(value: Any) -> Any:
    """Rename ROS1 time fields, drop header.seq and map null to NaN, recursively."""
    if isinstance(value, dict):
        keys = set(value)
        if keys == {'secs', 'nsecs'}:
            return {'sec': int(value['secs']), 'nanosec': int(value['nsecs'])}
        out = {}
        for key, item in value.items():
            if key == 'seq' and keys == _HEADER_KEYS:
                continue
            out[key] = ros1_to_ros2_fields(item)
        return out
    if isinstance(value, list):
        return [ros1_to_ros2_fields(v) for v in value]
    if value is None:
        return float('nan')
    return value


def _fix_diagnostic_array(fields: Dict[str, Any]) -> Dict[str, Any]:
    for status in fields.get('status', []) or []:
        level = status.get('level')
        if isinstance(level, int) and not isinstance(level, bool):
            status['level'] = bytes([level & 0xFF])
        elif isinstance(level, str) and len(level) == 1:
            status['level'] = level.encode('latin-1')
    return fields


# Per ROS 2 type fixes applied after the generic conversion.
TYPE_FIXES: Dict[str, Callable[[Dict[str, Any]], Dict[str, Any]]] = {
    'diagnostic_msgs/msg/DiagnosticArray': _fix_diagnostic_array,
}


def to_ros2_fields(ros2_type: str, msg: Dict[str, Any]) -> Dict[str, Any]:
    """Convert one rosbridge ROS1 message dict into ROS 2 fields for ros2_type."""
    if not isinstance(msg, dict):
        raise TypeError('rosbridge message must be a JSON object')
    fields = ros1_to_ros2_fields(msg)
    fix = TYPE_FIXES.get(ros2_type)
    return fix(fields) if fix else fields
