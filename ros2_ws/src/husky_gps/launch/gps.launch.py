"""
GPS driver only: nmea_serial_driver publishing /fix (sensor_msgs/NavSatFix, frame gps_link).

ros2 launch husky_gps gps.launch.py
Optional: port:=/dev/serial/by-id/usb-... baud:=9600 params_file:=/path/gps.yaml
(port and baud given here win over params_file; empty = use the YAML value)
"""

import os

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument, OpaqueFunction
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def _driver(context):
    params = [LaunchConfiguration('params_file').perform(context)]
    overrides = {}
    port = LaunchConfiguration('port').perform(context)
    baud = LaunchConfiguration('baud').perform(context)
    if port:
        overrides['port'] = port
    if baud:
        overrides['baud'] = int(baud)
    if overrides:
        params.append(overrides)
    return [Node(
        package='nmea_navsat_driver', executable='nmea_serial_driver',
        name='nmea_navsat_driver', parameters=params, output='screen',
        respawn=True, respawn_delay=3.0)]


def generate_launch_description():
    """Build the launch description."""
    share = get_package_share_directory('husky_gps')
    return LaunchDescription([
        DeclareLaunchArgument(
            'params_file', default_value=os.path.join(share, 'config', 'gps.yaml'),
            description='nmea_navsat_driver parameters'),
        DeclareLaunchArgument(
            'port', default_value='',
            description='Serial port override, e.g. /dev/serial/by-id/usb-... (empty: YAML)'),
        DeclareLaunchArgument(
            'baud', default_value='', description='Baud rate override (empty: YAML)'),
        OpaqueFunction(function=_driver),
    ])
