"""
Teleop safety chain: teleop_limiter, link_watchdog, twist_mux, speed_gate.

ros2 launch husky_teleop_safety teleop_safety.launch.py
Optional: params_file:=/path/teleop_safety.yaml twist_mux_params:=/path/twist_mux.yaml
"""

import os

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description():
    """Build the launch description."""
    share = get_package_share_directory('husky_teleop_safety')
    params = LaunchConfiguration('params_file')
    mux_params = LaunchConfiguration('twist_mux_params')
    return LaunchDescription([
        DeclareLaunchArgument(
            'params_file', default_value=os.path.join(share, 'config', 'teleop_safety.yaml'),
            description='Parameters for teleop_limiter, link_watchdog and speed_gate'),
        DeclareLaunchArgument(
            'twist_mux_params', default_value=os.path.join(share, 'config', 'twist_mux.yaml'),
            description='twist_mux topics and locks'),
        Node(package='husky_teleop_safety', executable='link_watchdog',
             name='link_watchdog', parameters=[params], output='screen'),
        Node(package='husky_teleop_safety', executable='teleop_limiter',
             name='teleop_limiter', parameters=[params], output='screen'),
        Node(package='twist_mux', executable='twist_mux', name='twist_mux',
             parameters=[mux_params], remappings=[('cmd_vel_out', '/cmd_vel_mux')],
             output='screen'),
        Node(package='husky_teleop_safety', executable='speed_gate',
             name='speed_gate', parameters=[params], output='screen'),
    ])
