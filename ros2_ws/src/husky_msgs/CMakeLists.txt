cmake_minimum_required(VERSION 3.8)
project(husky_msgs)

# ROS 2 copy of the Husky's ROS1 husky_msgs (only HuskyStatus), for husky_ros1_relay.
find_package(ament_cmake REQUIRED)
find_package(rosidl_default_generators REQUIRED)
find_package(std_msgs REQUIRED)

rosidl_generate_interfaces(${PROJECT_NAME}
  "msg/HuskyStatus.msg"
  DEPENDENCIES std_msgs
)

ament_export_dependencies(rosidl_default_runtime)
ament_package()
