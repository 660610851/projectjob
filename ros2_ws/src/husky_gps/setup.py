from glob import glob

from setuptools import setup

package_name = 'husky_gps'

setup(
    name=package_name,
    version='0.1.0',
    packages=[],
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
    description='GPS (NEO-M8N via nmea_navsat_driver) and rosbridge launch for the dashboard',
    license='TODO: License declaration',
    tests_require=['pytest'],
)
