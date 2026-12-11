from glob import glob

from setuptools import find_packages, setup

package_name = 'husky_teleop_safety'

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
    description='Keyboard teleop safety chain for the Husky sensor box',
    license='TODO: License declaration',
    tests_require=['pytest'],
    entry_points={
        'console_scripts': [
            'teleop_limiter = husky_teleop_safety.teleop_limiter_node:main',
            'link_watchdog = husky_teleop_safety.link_watchdog_node:main',
            'speed_gate = husky_teleop_safety.speed_gate_node:main',
        ],
    },
)
