"""Unit tests for the topic table rules (config/topics.yaml)."""

import os

from husky_ros1_relay.topics import load_topic_table, parse_topic_table
import pytest

CONFIG = os.path.join(os.path.dirname(__file__), '..', 'config', 'topics.yaml')


def _status(**kw):
    entry = {'ros1_topic': '/status', 'ros1_type': 'husky_msgs/HuskyStatus',
             'ros2_topic': '/status', 'ros2_type': 'husky_msgs/msg/HuskyStatus'}
    entry.update(kw)
    return entry


def test_shipped_config_matches_design():
    table = load_topic_table(CONFIG)
    routes = {(f.ros1_topic, f.ros2_topic, f.ros2_type, f.throttle_ms) for f in table.from_husky}
    assert routes == {
        ('/status', '/status', 'husky_msgs/msg/HuskyStatus', 0),
        ('/odometry/filtered', '/odometry/filtered', 'nav_msgs/msg/Odometry', 100),
        ('/diagnostics', '/husky/diagnostics', 'diagnostic_msgs/msg/DiagnosticArray', 1000),
    }
    assert [(t.ros2_topic, t.ros1_topic, t.ros1_type) for t in table.to_husky] == [
        ('/husky/cmd_vel', '/cmd_vel', 'geometry_msgs/Twist')]


def test_ros2_cmd_vel_is_never_bridged():
    with pytest.raises(ValueError, match='never'):
        parse_topic_table({'to_husky': [{'ros2_topic': '/cmd_vel', 'ros1_topic': '/cmd_vel'}]})


def test_only_twist_to_husky():
    with pytest.raises(ValueError, match='Twist'):
        parse_topic_table({'to_husky': [{'ros2_topic': '/a', 'ros1_topic': '/b',
                                         'ros1_type': 'std_msgs/Bool',
                                         'ros2_type': 'std_msgs/msg/Bool'}]})


def test_single_command_source():
    with pytest.raises(ValueError, match='at most one'):
        parse_topic_table({'to_husky': [{'ros2_topic': '/a', 'ros1_topic': '/b'},
                                        {'ros2_topic': '/c', 'ros1_topic': '/d'}]})


def test_no_loops():
    with pytest.raises(ValueError, match='both'):
        parse_topic_table({'from_husky': [_status(ros1_topic='/cmd_vel')],
                           'to_husky': [{'ros2_topic': '/husky/cmd_vel',
                                         'ros1_topic': '/cmd_vel'}]})


def test_disabled_entries_skipped():
    table = parse_topic_table({'from_husky': [_status(enabled=False)]})
    assert table.from_husky == [] and table.to_husky == []


@pytest.mark.parametrize('bad', [
    {'ros1_type': 'husky_msgs/msg/HuskyStatus'},   # ROS 2 form on the ROS1 side
    {'ros2_type': 'husky_msgs/HuskyStatus'},       # ROS1 form on the ROS 2 side
    {'ros2_topic': 'status'},                      # relative name
    {'throttle_ms': -1},
    {'throttle_ms': 0.5},
])
def test_bad_entries_rejected(bad):
    with pytest.raises(ValueError):
        parse_topic_table({'from_husky': [_status(**bad)]})


def test_duplicate_ros2_topic_rejected():
    with pytest.raises(ValueError, match='duplicate'):
        parse_topic_table({'from_husky': [_status(), _status(ros1_topic='/other')]})
