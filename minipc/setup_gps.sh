#!/usr/bin/env bash
# GPS (u-blox NEO-M8N over USB) on the mini PC, for the husky_gps ROS 2 package (docs/gps.md).
# Installs ros-jazzy-nmea-navsat-driver and ros-jazzy-rosbridge-suite, the udev rule that names
# the u-blox /dev/gps (minipc/99-husky-gps.rules), opens rosbridge port 9090 if ufw is active, and
# installs husky-gps.service (GPS driver + rosbridge + rosapi, starts at boot, like go2rtc).
# Build the workspace first, as husky (the service runs the built husky_gps package):
#   cd ~/projectjob/ros2_ws && colcon build --symlink-install
# Run it from the repo:   sudo bash minipc/setup_gps.sh
# The husky_gps default port is the GPS's /dev/serial/by-id/... path, so /dev/gps is optional.
# GPS on a USB-UART board (husky-box: CP2102, 10c4:ea60, serial 0001; see lsusb and
# udevadm info -a -n /dev/ttyUSB0 | grep serial) -> also give it /dev/gps:
#   sudo GPS_USB_ID=10c4:ea60 GPS_USB_SERIAL=0001 bash minipc/setup_gps.sh
# 10c4:ea60 and serial 0001 are generic: an ESP32 board with a CP2102 can match too and would
# take /dev/gps. Then use /dev/serial/by-path/... (the physical USB port) as port instead.
# Safe to re-run: rewrites the rule files and the unit, reloads udev, restarts the service.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0" >&2
  exit 1
fi

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RULE_SRC="$REPO/minipc/99-husky-gps.rules"
RULE_DST=/etc/udev/rules.d/99-husky-gps.rules
EXTRA_RULE=/etc/udev/rules.d/99-husky-gps-local.rules
TARGET_USER="${SUDO_USER:-husky}"
WS="$REPO/ros2_ws"
UNIT=/etc/systemd/system/husky-gps.service
ROS_DOMAIN_ID_VALUE=42   # must match minipc/setup_minipc.sh and the dashboard

step() { echo; echo "=== $* ==="; }

if [[ ! -f "$WS/install/setup.bash" || ! -d "$WS/install/husky_gps" ]]; then
  echo "husky_gps is not built in $WS. As $TARGET_USER (without sudo) run:" >&2
  echo "  cd $WS && colcon build --symlink-install" >&2
  echo "then re-run: sudo bash $0" >&2
  exit 1
fi

step "1/5 ROS 2 packages"
[[ -f /opt/ros/jazzy/setup.bash ]] || { echo "ROS 2 Jazzy not found. Run minipc/setup_minipc.sh first." >&2; exit 1; }
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ros-jazzy-nmea-navsat-driver ros-jazzy-rosbridge-suite

step "2/5 udev rule /dev/gps"
install -m 0644 "$RULE_SRC" "$RULE_DST"
echo "Installed $RULE_DST (u-blox native USB)."
if [[ -n "${GPS_USB_ID:-}" ]]; then
  if [[ ! "$GPS_USB_ID" =~ ^[0-9a-fA-F]{4}:[0-9a-fA-F]{4}$ ]]; then
    echo "GPS_USB_ID must look like 10c4:ea60 (VID:PID from lsusb)." >&2
    exit 1
  fi
  vid="${GPS_USB_ID%%:*}"; pid="${GPS_USB_ID##*:}"
  vid="${vid,,}"; pid="${pid,,}"
  serial="${GPS_USB_SERIAL:-}"
  if [[ -n "$serial" && ! "$serial" =~ ^[A-Za-z0-9_.-]+$ ]]; then
    echo "GPS_USB_SERIAL may only hold letters, digits, '.', '_' and '-'." >&2
    exit 1
  fi
  match="ATTRS{idVendor}==\"$vid\", ATTRS{idProduct}==\"$pid\""
  if [[ -n "$serial" ]]; then match="$match, ATTRS{serial}==\"$serial\""; fi
  cat > "$EXTRA_RULE" <<RULE
# Written by minipc/setup_gps.sh (GPS_USB_ID=$vid:$pid GPS_USB_SERIAL=$serial): USB-UART GPS -> /dev/gps.
SUBSYSTEM=="tty", $match, SYMLINK+="gps", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"
RULE
  echo "Installed $EXTRA_RULE: $match"
  [[ -n "$serial" ]] || echo "WARNING: no GPS_USB_SERIAL: every $vid:$pid serial device becomes /dev/gps."
elif [[ -f "$EXTRA_RULE" ]]; then
  echo "Keeping $EXTRA_RULE from an earlier run (delete it to drop the USB-UART /dev/gps)."
fi
udevadm control --reload-rules
udevadm trigger --subsystem-match=tty

step "3/5 Serial access"
if grep -qw dialout <<<"$(id -nG "$TARGET_USER")"; then
  echo "$TARGET_USER is in dialout."
else
  usermod -aG dialout "$TARGET_USER"
  echo "Added $TARGET_USER to dialout: log out and back in (or reboot) once."
fi

step "4/5 Firewall (rosbridge 9090)"
if command -v ufw >/dev/null && grep -q '^Status: active' <<<"$(ufw status)"; then
  ufw allow 9090/tcp   # rosbridge WebSocket for the dashboard
else
  echo "ufw not active, nothing to open."
fi

step "5/5 systemd service husky-gps (starts at boot)"
cat > "$UNIT" <<EOF
[Unit]
Description=GPS (nmea_navsat_driver, /fix) + rosbridge 9090 + rosapi for the dashboard
After=network-online.target
Wants=network-online.target

[Service]
User=${TARGET_USER}
WorkingDirectory=${WS}
Environment=ROS_DOMAIN_ID=${ROS_DOMAIN_ID_VALUE}
Environment=PYTHONUNBUFFERED=1
Environment=RCUTILS_COLORIZED_OUTPUT=0
ExecStart=/bin/bash -c 'source /opt/ros/jazzy/setup.bash && source ${WS}/install/setup.bash && exec ros2 launch husky_gps gps_dashboard.launch.py'
# SIGINT = Ctrl+C: ros2 launch shuts its nodes down cleanly.
KillSignal=SIGINT
TimeoutStopSec=15
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable husky-gps
systemctl restart husky-gps
sleep 5
systemctl --no-pager --lines=8 status husky-gps || true

echo
echo "GPS serial ports by ID:"
ls -l /dev/serial/by-id/ 2>/dev/null || echo "  (none: GPS not plugged in?)"
if [[ -e /dev/gps ]]; then
  echo "/dev/gps -> $(readlink -f /dev/gps)"
else
  echo "/dev/gps not present (only made for u-blox native USB or with GPS_USB_ID)."
  echo "Fine: the default port in ros2_ws/src/husky_gps/config/gps.yaml is the by-id path."
fi
echo
echo "Done. husky-gps starts at every boot (GPS driver + rosbridge ws://$(hostname).local:9090)."
echo "  Check:   ros2 topic echo /fix --field status.status   (-1 = no fix yet)"
echo "  Logs:    journalctl -u husky-gps -f"
echo "  After a git pull that changes ros2_ws: colcon build --symlink-install, then"
echo "           sudo systemctl restart husky-gps"
echo "  Off:     sudo systemctl disable --now husky-gps"
