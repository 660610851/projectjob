# ROS 2 copy of the Husky's ROS1 message husky_msgs/HuskyStatus (Clearpath, BSD licence).
# Source: https://github.com/husky/husky/blob/noetic-devel/husky_msgs/msg/HuskyStatus.msg
# (fetched December 2026, husky_msgs 0.6.10). Same field names, types and order so the
# husky_ros1_relay can copy the rosbridge JSON field by field. Only change for ROS 2:
# "Header" is written as "std_msgs/Header". Confirm on the Husky with
# `rosmsg show husky_msgs/HuskyStatus`.

std_msgs/Header header

# MCU Uptime, in ms
uint32 uptime

# ROS Control loop frequency (PC-side)
float64 ros_control_loop_freq

# Current draw of platform components, in amps
float64 mcu_and_user_port_current
float64 left_driver_current
float64 right_driver_current

# Voltage of platform components, in volts
float64 battery_voltage
float64 left_driver_voltage
float64 right_driver_voltage

# Component temperatures, in C
float64 left_driver_temp
float64 right_driver_temp
float64 left_motor_temp
float64 right_motor_temp

# Battery capacity (Wh) and charge (%) estimate
uint16 capacity_estimate
float64 charge_estimate

# Husky error/stop conditions
bool timeout
bool lockout
bool e_stop
bool ros_pause
bool no_battery
bool current_limit
