#!/usr/bin/env bash
# GPS (u-blox NEO-M8N over USB) on the mini PC, for the husky_gps ROS 2 package (docs/gps.md).
# Installs ros-jazzy-nmea-navsat-driver and ros-jazzy-rosbridge-suite, the udev rule that names
# the u-blox /dev/gps (minipc/99-husky-gps.rules), and opens rosbridge port 9090 if ufw is active.
# Run it from the repo:   sudo bash minipc/setup_gps.sh
# The husky_gps default port is the GPS's /dev/serial/by-id/... path, so /dev/gps is optional.
# GPS on a USB-UART board (husky-box: CP2102, 10c4:ea60, serial 0001; see lsusb and
# udevadm info -a -n /dev/ttyUSB0 | grep serial) -> also give it /dev/gps:
#   sudo GPS_USB_ID=10c4:ea60 GPS_USB_SERIAL=0001 bash minipc/setup_gps.sh
# 10c4:ea60 and serial 0001 are generic: an ESP32 board with a CP2102 can match too and would
# take /dev/gps. Then use /dev/serial/by-path/... (the physical USB port) as port instead.
# Safe to re-run: rewrites the rule files and reloads udev.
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

step() { echo; echo "=== $* ==="; }

step "1/4 ROS 2 packages"
[[ -f /opt/ros/jazzy/setup.bash ]] || { echo "ROS 2 Jazzy not found. Run minipc/setup_minipc.sh first." >&2; exit 1; }
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ros-jazzy-nmea-navsat-driver ros-jazzy-rosbridge-suite

step "2/4 udev rule /dev/gps"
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

step "3/4 Serial access"
if grep -qw dialout <<<"$(id -nG "$TARGET_USER")"; then
  echo "$TARGET_USER is in dialout."
else
  usermod -aG dialout "$TARGET_USER"
  echo "Added $TARGET_USER to dialout: log out and back in (or reboot) once."
fi

step "4/4 Firewall (rosbridge 9090)"
if command -v ufw >/dev/null && grep -q '^Status: active' <<<"$(ufw status)"; then
  ufw allow 9090/tcp   # rosbridge WebSocket for the dashboard
else
  echo "ufw not active, nothing to open."
fi

echo
sleep 1
echo "GPS serial ports by ID:"
ls -l /dev/serial/by-id/ 2>/dev/null || echo "  (none: GPS not plugged in?)"
if [[ -e /dev/gps ]]; then
  echo "/dev/gps -> $(readlink -f /dev/gps)"
else
  echo "/dev/gps not present (only made for u-blox native USB or with GPS_USB_ID)."
  echo "Fine: the default port in ros2_ws/src/husky_gps/config/gps.yaml is the by-id path."
fi
echo "Next: cd ~/projectjob/ros2_ws && colcon build --symlink-install && source install/setup.bash"
echo "      ros2 launch husky_gps gps_dashboard.launch.py"
