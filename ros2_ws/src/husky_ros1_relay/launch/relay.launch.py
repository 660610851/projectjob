"""
ROS1 (Husky) <-> ROS 2 relay.

ros2 launch husky_ros1_relay relay.launch.py
Optional: params_file:=/path/relay.yaml (copy config/relay.yaml, e.g. to change url)
"""

import os

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description():
    """Build the launch description."""
    share = get_package_share_directory('husky_ros1_relay')
    return LaunchDescription([
        DeclareLaunchArgument(
            'params_file', default_value=os.path.join(share, 'config', 'relay.yaml'),
            description='Parameters of husky_ros1_relay'),
        Node(package='husky_ros1_relay', executable='relay', name='husky_ros1_relay',
             parameters=[LaunchConfiguration('params_file')],
             output='screen'),
    ])
