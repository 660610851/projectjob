#!/usr/bin/env bash
# Install systemd services that start the mini PC's ROS 2 nodes at boot (docs/ros1-bridge.md
# section 5). Each service runs as user husky with ROS_DOMAIN_ID=42, sources ROS 2 Jazzy and
# the workspace install, and restarts by itself (Restart=always, RestartSec=2).
#
#   relay          husky-ros1-relay.service     ros2 launch husky_ros1_relay relay.launch.py
#   rosbridge      husky-rosbridge.service      ros2 launch rosbridge_server rosbridge_websocket_launch.xml
#   teleop-safety  husky-teleop-safety.service  ros2 launch husky_teleop_safety teleop_safety.launch.py
#
# Build the workspace first (as husky, not root):
#   cd ~/projectjob/ros2_ws && colcon build --packages-select husky_msgs husky_ros1_relay
# Run it:
#   sudo bash minipc/setup_ros_services.sh                 (relay only, the default)
#   sudo bash minipc/setup_ros_services.sh relay rosbridge teleop-safety
#   sudo bash minipc/setup_ros_services.sh --remove relay  (stop, disable, delete the unit)
# Other workspace: sudo HUSKY_WS=/path/to/ros2_ws bash minipc/setup_ros_services.sh
# Safe to re-run: rewrites the units, reloads systemd and restarts the selected services.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0 $*" >&2
  exit 1
fi

RUN_USER=husky
WS="${HUSKY_WS:-/home/${RUN_USER}/projectjob/ros2_ws}"
ROS_SETUP=/opt/ros/jazzy/setup.bash
DOMAIN_ID=42
UNIT_DIR=/etc/systemd/system

remove=false
if [[ "${1:-}" == "--remove" ]]; then
  remove=true
  shift
fi
services=("$@")
if [[ ${#services[@]} -eq 0 ]]; then
  services=(relay)
fi

# name -> unit, description, launch command, apt package needed, workspace package needed
unit_of() {
  case "$1" in
    relay) echo husky-ros1-relay ;;
    rosbridge) echo husky-rosbridge ;;
    teleop-safety) echo husky-teleop-safety ;;
    *) echo "Unknown service '$1' (use: relay, rosbridge, teleop-safety)" >&2; return 1 ;;
  esac
}
description_of() {
  case "$1" in
    relay) echo "Husky ROS1 relay: ROS 2 <-> Husky rosbridge ws://192.168.131.1:9090" ;;
    rosbridge) echo "rosbridge (ROS 2) WebSocket :9090 for the operator dashboard" ;;
    teleop-safety) echo "Husky teleop safety chain (limiter, link watchdog, twist_mux, speed gate)" ;;
  esac
}
launch_of() {
  case "$1" in
    relay) echo "ros2 launch husky_ros1_relay relay.launch.py" ;;
    rosbridge) echo "ros2 launch rosbridge_server rosbridge_websocket_launch.xml" ;;
    teleop-safety) echo "ros2 launch husky_teleop_safety teleop_safety.launch.py" ;;
  esac
}
apt_of() {
  case "$1" in
    relay) echo python3-websocket ;;
    rosbridge) echo ros-jazzy-rosbridge-suite ;;
    teleop-safety) echo ros-jazzy-twist-mux ;;
  esac
}
ws_pkg_of() {
  case "$1" in
    relay) echo husky_ros1_relay ;;
    rosbridge) echo husky_msgs ;;  # rosbridge needs it to serve /status to the dashboard
    teleop-safety) echo husky_teleop_safety ;;
  esac
}

for s in "${services[@]}"; do
  unit_of "$s" >/dev/null
done

if $remove; then
  for s in "${services[@]}"; do
    unit="$(unit_of "$s").service"
    systemctl disable --now "$unit" 2>/dev/null || true
    rm -f "${UNIT_DIR}/${unit}"
    echo "Removed ${unit}."
  done
  systemctl daemon-reload
  exit 0
fi

if [[ ! -f "$ROS_SETUP" ]]; then
  echo "ROS 2 Jazzy not found ($ROS_SETUP). Run minipc/setup_minipc.sh first." >&2
  exit 1
fi
if ! id "$RUN_USER" >/dev/null 2>&1; then
  echo "User $RUN_USER does not exist." >&2
  exit 1
fi

# apt dependencies (idempotent)
missing=()
for s in "${services[@]}"; do
  pkg="$(apt_of "$s")"
  if ! dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q "install ok installed"; then
    missing+=("$pkg")
  fi
done
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "Installing: ${missing[*]}"
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y "${missing[@]}"
fi

# The workspace must be built (as husky) before the services can start.
for s in "${services[@]}"; do
  pkg="$(ws_pkg_of "$s")"
  if [[ ! -f "${WS}/install/setup.bash" || ! -d "${WS}/install/${pkg}" ]]; then
    echo "Package ${pkg} is not built in ${WS}. As ${RUN_USER} (not root):" >&2
    echo "  cd ${WS} && source ${ROS_SETUP} && colcon build" >&2
    exit 1
  fi
done

for s in "${services[@]}"; do
  unit="$(unit_of "$s").service"
  cat > "${UNIT_DIR}/${unit}" <<EOF
# Installed by minipc/setup_ros_services.sh; re-run the script instead of editing this file.
[Unit]
Description=$(description_of "$s")
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User=${RUN_USER}
Group=${RUN_USER}
Environment=ROS_DOMAIN_ID=${DOMAIN_ID}
Environment=PYTHONUNBUFFERED=1
ExecStart=/bin/bash -c 'source ${ROS_SETUP} && source ${WS}/install/setup.bash && exec $(launch_of "$s")'
Restart=always
RestartSec=2
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
EOF
  echo "Wrote ${UNIT_DIR}/${unit}"
done

systemctl daemon-reload
for s in "${services[@]}"; do
  unit="$(unit_of "$s").service"
  systemctl enable "$unit" >/dev/null
  systemctl restart "$unit"
  sleep 2
  if systemctl is-active --quiet "$unit"; then
    echo "${unit}: enabled and running. Logs: journalctl -u ${unit} -f"
  else
    echo "${unit}: enabled but NOT running. Check: journalctl -u ${unit} -n 50 --no-pager" >&2
  fi
done
