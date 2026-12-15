from glob import glob

from setuptools import find_packages, setup

package_name = 'husky_ros1_relay'

setup(
    name=package_name,
    version='0.1.0',
    packages=find_packages(exclude=['test']),
    data_files=[
        ('share/ament_index/resource_index/packages', ['resource/' + package_name]),
        ('share/' + package_name, ['package.xml']),
        ('share/' + package_name + '/launch', glob('launch/*.launch.py')),
        ('share/' + package_name + '/config', glob('config/*.yaml')),
    ],
    install_requires=['setuptools'],
    zip_safe=True,
    maintainer='husky',
    maintainer_email='husky@husky-box.local',
    description='ROS1 (Husky) <-> ROS 2 relay over the Husky rosbridge',
    license='TODO: License declaration',
    tests_require=['pytest'],
    entry_points={
        'console_scripts': [
            'relay = husky_ros1_relay.relay_node:main',
        ],
    },
)
