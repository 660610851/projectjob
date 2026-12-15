"""Unit tests for the rosbridge JSON <-> ROS 2 field conversions (no ROS needed)."""

import json
import math
import os

from husky_ros1_relay.convert import (advertise_op, encode, parse_incoming, publish_op,
                                      subscribe_op, to_ros2_fields, twist_to_ros1)
import pytest

HUSKY_STATUS_MSG = os.path.join(os.path.dirname(__file__), '..', '..', 'husky_msgs', 'msg',
                                'HuskyStatus.msg')

# What the Husky's ROS1 rosbridge sends for /status (field set of husky_msgs/HuskyStatus).
STATUS_JSON = json.dumps({
    'op': 'publish', 'topic': '/status', 'msg': {
        'header': {'seq': 4711, 'stamp': {'secs': 1765800000, 'nsecs': 123456789},
                   'frame_id': ''},
        'uptime': 3600000, 'ros_control_loop_freq': 49.9,
        'mcu_and_user_port_current': 1.2, 'left_driver_current': 0.0,
        'right_driver_current': 0.0, 'battery_voltage': 26.4, 'left_driver_voltage': 26.3,
        'right_driver_voltage': 26.3, 'left_driver_temp': 31.0, 'right_driver_temp': 30.5,
        'left_motor_temp': 28.0, 'right_motor_temp': 28.5, 'capacity_estimate': 400,
        'charge_estimate': 0.82, 'timeout': True, 'lockout': False, 'e_stop': False,
        'ros_pause': False, 'no_battery': False, 'current_limit': False}})

ODOM_MSG = {
    'header': {'seq': 9, 'stamp': {'secs': 1765800001, 'nsecs': 5}, 'frame_id': 'odom'},
    'child_frame_id': 'base_link',
    'pose': {'pose': {'position': {'x': 1.5, 'y': -0.25, 'z': 0.0},
                      'orientation': {'x': 0.0, 'y': 0.0, 'z': 0.38268343, 'w': 0.92387953}},
             'covariance': [0.0] * 36},
    'twist': {'twist': {'linear': {'x': 0.4, 'y': 0.0, 'z': 0.0},
                        'angular': {'x': 0.0, 'y': 0.0, 'z': -0.1}},
              'covariance': [0.01] + [0.0] * 35},
}


# --- ROS 2 -> ROS1 ----------------------------------------------------------------------
def test_twist_to_publish_json():
    twist = twist_to_ros1((0.3, 0.0, 0.0), (0.0, 0.0, -0.5), 1.0, 1.5)
    text = encode(publish_op('/cmd_vel', twist))
    assert json.loads(text) == {
        'op': 'publish', 'topic': '/cmd_vel',
        'msg': {'linear': {'x': 0.3, 'y': 0.0, 'z': 0.0},
                'angular': {'x': 0.0, 'y': 0.0, 'z': -0.5}}}
    assert ' ' not in text  # compact


def test_twist_values_are_floats_and_clamped():
    twist = twist_to_ros1((2, -3.0, 0), (0, 0, 9.0), 1.0, 1.5)
    assert twist['linear'] == {'x': 1.0, 'y': -1.0, 'z': 0.0}
    assert twist['angular']['z'] == 1.5
    assert all(isinstance(v, float) for part in twist.values() for v in part.values())


@pytest.mark.parametrize('bad', [float('nan'), float('inf'), -float('inf'), None, 'x'])
def test_twist_non_finite_becomes_zero(bad):
    twist = twist_to_ros1((bad, 0.0, 0.0), (0.0, 0.0, bad), 1.0, 1.5)
    assert twist['linear']['x'] == 0.0
    assert twist['angular']['z'] == 0.0
    encode(publish_op('/cmd_vel', twist))  # strict JSON, must not raise


def test_twist_rejects_bad_limits_and_shapes():
    with pytest.raises(ValueError):
        twist_to_ros1((0, 0, 0), (0, 0, 0), -1.0, 1.0)
    with pytest.raises(ValueError):
        twist_to_ros1((0, 0), (0, 0, 0), 1.0, 1.0)


def test_encode_refuses_nan():
    with pytest.raises(ValueError):
        encode({'op': 'publish', 'msg': {'x': float('nan')}})


def test_advertise_and_subscribe_ops():
    assert advertise_op('/cmd_vel', 'geometry_msgs/Twist') == {
        'op': 'advertise', 'topic': '/cmd_vel', 'type': 'geometry_msgs/Twist'}
    assert subscribe_op('/odometry/filtered', 'nav_msgs/Odometry', 100) == {
        'op': 'subscribe', 'topic': '/odometry/filtered', 'type': 'nav_msgs/Odometry',
        'throttle_rate': 100, 'queue_length': 1}
    assert subscribe_op('/s', 'a/B', -5, 0)['throttle_rate'] == 0
    assert subscribe_op('/s', 'a/B', -5, 0)['queue_length'] == 1


# --- ROS1 -> ROS 2 ----------------------------------------------------------------------
def test_parse_incoming():
    assert parse_incoming(STATUS_JSON)['topic'] == '/status'
    assert parse_incoming('not json') is None
    assert parse_incoming('[1, 2]') is None
    assert parse_incoming('{"topic": "/x"}') is None


def test_status_to_ros2_fields():
    msg = parse_incoming(STATUS_JSON)['msg']
    fields = to_ros2_fields('husky_msgs/msg/HuskyStatus', msg)
    assert fields['header'] == {'stamp': {'sec': 1765800000, 'nanosec': 123456789},
                                'frame_id': ''}
    assert fields['battery_voltage'] == 26.4
    assert fields['e_stop'] is False and fields['timeout'] is True
    assert fields['capacity_estimate'] == 400
    assert msg['header']['seq'] == 4711  # input not modified


def test_status_fields_match_husky_msgs_definition():
    if not os.path.exists(HUSKY_STATUS_MSG):
        pytest.skip('husky_msgs not next to this package')
    names = []
    with open(HUSKY_STATUS_MSG, encoding='utf-8') as f:
        for line in f:
            line = line.split('#', 1)[0].strip()
            if line:
                names.append(line.split()[1])
    fields = to_ros2_fields('husky_msgs/msg/HuskyStatus', parse_incoming(STATUS_JSON)['msg'])
    assert names == list(fields)  # same names, same order


def test_odometry_to_ros2_fields():
    fields = to_ros2_fields('nav_msgs/msg/Odometry', ODOM_MSG)
    assert fields['header'] == {'stamp': {'sec': 1765800001, 'nanosec': 5}, 'frame_id': 'odom'}
    assert fields['child_frame_id'] == 'base_link'
    assert fields['twist']['twist']['linear']['x'] == 0.4
    assert fields['twist']['twist']['angular']['z'] == -0.1
    assert fields['pose']['pose']['orientation']['w'] == 0.92387953
    assert len(fields['pose']['covariance']) == 36
    assert fields['twist']['covariance'][0] == 0.01


def test_null_becomes_nan():
    fields = to_ros2_fields('nav_msgs/msg/Odometry',
                            {'pose': {'covariance': [None, 1.0]}, 'child_frame_id': 'b'})
    assert math.isnan(fields['pose']['covariance'][0])
    assert fields['pose']['covariance'][1] == 1.0


def test_seq_only_dropped_from_headers():
    fields = to_ros2_fields('x/msg/Y', {'seq': 3, 'data': {'seq': 1, 'other': 2}})
    assert fields == {'seq': 3, 'data': {'seq': 1, 'other': 2}}


def test_diagnostics_level_becomes_byte():
    msg = {'header': {'seq': 1, 'stamp': {'secs': 1, 'nsecs': 2}, 'frame_id': ''},
           'status': [{'level': 2, 'name': 'husky: battery', 'message': 'low',
                       'hardware_id': 'husky', 'values': [{'key': 'v', 'value': '22.1'}]},
                      {'level': 0, 'name': 'ok', 'message': '', 'hardware_id': '',
                       'values': []}]}
    fields = to_ros2_fields('diagnostic_msgs/msg/DiagnosticArray', msg)
    assert fields['status'][0]['level'] == b'\x02'
    assert fields['status'][1]['level'] == b'\x00'
    assert fields['status'][0]['values'] == [{'key': 'v', 'value': '22.1'}]
    assert fields['header']['stamp'] == {'sec': 1, 'nanosec': 2}


def test_non_dict_message_rejected():
    with pytest.raises(TypeError):
        to_ros2_fields('nav_msgs/msg/Odometry', [1, 2])
