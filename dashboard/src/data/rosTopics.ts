/**
 * Every ROS topic, service and action the dashboard uses, in one place.
 * Names and types must match what runs on the mini PC (ROS 2 Jazzy, rosbridge_server).
 * Message types use the ROS 2 "pkg/msg/Type" form.
 */
export const rosTopics = {
  /** GPS fix from the GPS driver (or navsat_transform's filtered fix). */
  fix: { name: '/fix', type: 'sensor_msgs/msg/NavSatFix' },

  /** Fused odometry from robot_localization (speed and yaw). */
  odometry: { name: '/odometry/filtered', type: 'nav_msgs/msg/Odometry' },

  /**
   * Husky base status (battery voltage, temperatures, e-stop).
   * TODO: confirm the name/type once the ROS1 <-> ROS2 bridge runs. On ROS1 Noetic the
   * Husky publishes husky_msgs/HuskyStatus on /status; the bridge needs that message
   * built on both sides. Field names below follow HuskyStatus (battery_voltage, ...).
   */
  huskyStatus: { name: '/status', type: 'husky_msgs/msg/HuskyStatus' },

  /**
   * Link from the mini PC to the Husky (husky_ros1_relay), JSON at 1 Hz and on every change:
   * {"connected": true, "rx_age_s": 0.08, "msg_age_s": {"/status": 0.4, ...},
   *  "last_error": "", "cmd_sent": 120, "cmd_dropped_stale": 0, ...}
   * Only on the ROS 2 path (rosbridge on the mini PC). Not shown in the UI yet
   * (future "Husky link" indicator). Contract: docs/ros1-bridge.md.
   */
  relayState: { name: '/husky/relay_state', type: 'std_msgs/msg/String' },

  /**
   * Mini PC health and modem stats as a JSON string:
   * {"cpu_pct": 34, "cpu_temp_c": 58, "upload_mbps": 4.2, "signal_dbm": -87}
   * TODO: write the small robot-side node that publishes this at 1 Hz.
   */
  system: { name: '/dashboard/system', type: 'std_msgs/msg/String' },

  /**
   * Mission progress as a JSON string:
   * {"state": "running"|"paused"|"stopped"|"idle"|"done", "active_index": 1, "total": 4, "distance_m": 52.1}
   * TODO: publish from the robot-side mission node (wraps Nav2 follow_gps_waypoints).
   */
  missionState: { name: '/dashboard/mission_state', type: 'std_msgs/msg/String' },

  /**
   * Mission commands as a JSON string (used when missionMode is 'topic'):
   * {"cmd": "start", "waypoints": [{"name": "Waypoint 1", "lat": 18.79, "lon": 98.95}]}
   * {"cmd": "pause"} | {"cmd": "resume"} | {"cmd": "stop"}
   */
  missionCmd: { name: '/dashboard/mission_cmd', type: 'std_msgs/msg/String' },

  /**
   * Zero twist published on STOP (several times). Kept for compatibility: the robot's
   * velocity chain no longer listens to /cmd_vel, so /dashboard/stop is the real stop.
   */
  cmdVel: { name: '/cmd_vel', type: 'geometry_msgs/msg/Twist' },

  /** STOP button / Space: latches the robot-side stop lock (docs/teleop.md). */
  stop: { name: '/dashboard/stop', type: 'std_msgs/msg/Empty' },

  /** Clears the latched STOP ("Clear stop" button). */
  resume: { name: '/dashboard/resume', type: 'std_msgs/msg/Empty' },

  /** "auto" | "manual", on change and re-sent every second (robot: unknown after 3 s). */
  mode: { name: '/dashboard/mode', type: 'std_msgs/msg/String', periodMs: 1000 },

  /**
   * Keyboard teleop in Manual mode: linear.x (m/s) and angular.z (rad/s, + left) only.
   * 20 Hz while a key is held, 3 zero messages on release, nothing when idle.
   */
  teleopCmdVel: { name: '/dashboard/teleop/cmd_vel', type: 'geometry_msgs/msg/Twist' },

  /**
   * Robot teleop limiter state as JSON at 5 Hz:
   * {"mode","active","limited_by","max_linear","max_angular","lock","linear","angular"}
   */
  teleopState: { name: '/teleop/state', type: 'std_msgs/msg/String' },

  /** Heartbeat at 2 Hz for the robot-side link watchdog. */
  heartbeat: { name: '/dashboard/heartbeat', type: 'std_msgs/msg/Empty', periodMs: 500 },

  /** Nav2 GPS waypoint follower (used when missionMode is 'nav2_action'). */
  followGpsWaypoints: {
    name: '/follow_gps_waypoints',
    type: 'nav2_msgs/action/FollowGPSWaypoints',
  },

  /** rosapi service used to measure round-trip latency to the robot. */
  getTime: { name: '/rosapi/get_time', type: 'rosapi_msgs/srv/GetTime', periodMs: 2000 },
} as const;

/**
 * How missions are sent:
 * - 'topic': JSON on /dashboard/mission_cmd, handled by a small robot-side node that
 *   supports pause/resume (recommended; Nav2 has no native pause).
 * - 'nav2_action': call follow_gps_waypoints directly through rosbridge. Pause is sent as
 *   a cancel; Resume re-sends the remaining waypoints.
 */
export const missionMode: 'topic' | 'nav2_action' = 'topic';
