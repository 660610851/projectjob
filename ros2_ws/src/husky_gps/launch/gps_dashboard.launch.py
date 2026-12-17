"""
GPS driver + rosbridge (WebSocket, port 9090) + rosapi: live GPS on the dashboard, mini PC alone.

ros2 launch husky_gps gps_dashboard.launch.py
Optional: port:=/dev/serial/by-id/usb-... baud:=9600 rosbridge_port:=9090
Laptop: bash laptop/start_session.sh minipc
"""

import os

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument, IncludeLaunchDescription
from launch.launch_description_sources import (
    AnyLaunchDescriptionSource, PythonLaunchDescriptionSource)
from launch.substitutions import LaunchConfiguration


def generate_launch_description():
    """Build the launch description."""
    gps_share = get_package_share_directory('husky_gps')
    bridge_share = get_package_share_directory('rosbridge_server')
    return LaunchDescription([
        DeclareLaunchArgument('port', default_value='', description='GPS serial port override'),
        DeclareLaunchArgument('baud', default_value='', description='GPS baud rate override'),
        DeclareLaunchArgument('rosbridge_port', default_value='9090',
                              description='rosbridge WebSocket port'),
        IncludeLaunchDescription(
            PythonLaunchDescriptionSource(
                os.path.join(gps_share, 'launch', 'gps.launch.py')),
            launch_arguments={'port': LaunchConfiguration('port'),
                              'baud': LaunchConfiguration('baud')}.items()),
        # rosbridge_websocket + rosapi (the dashboard measures latency with /rosapi/get_time).
        # respawn: a crashed rosbridge comes back. The GPS driver respawns too when the GPS is
        # unplugged, and no node has on_exit shutdown, so port 9090 stays up without the GPS.
        IncludeLaunchDescription(
            AnyLaunchDescriptionSource(
                os.path.join(bridge_share, 'launch', 'rosbridge_websocket_launch.xml')),
            launch_arguments={'port': LaunchConfiguration('rosbridge_port'),
                              'respawn': 'true'}.items()),
    ])
