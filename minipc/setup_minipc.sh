#!/usr/bin/env bash
# One-time setup for the Husky sensor box mini PC (MSI Cubi NUC AI, Ubuntu 24.04 "noble").
# Installs: system updates, ROS 2 Jazzy (ros-base + dev tools), Docker Engine.
# Run it once:   sudo bash ~/setup_minipc.sh
# Safe to re-run: every step checks or overwrites its own state.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0" >&2
  exit 1
fi

TARGET_USER="${SUDO_USER:-husky}"
TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
ROS_DOMAIN_ID_VALUE=42   # must match the laptop/dashboard
export DEBIAN_FRONTEND=noninteractive

step() { echo; echo "=== $* ==="; }

# apt-get update that fails on any unreachable repo, retried (phone hotspot DNS can blip).
apt_update() {
  for i in 1 2 3 4 5; do
    apt-get update --error-on=any && return 0
    echo "apt-get update failed (attempt $i/5), retrying in 10s..."; sleep 10
  done
  echo "Cannot reach package servers. Check the internet connection and re-run." >&2
  exit 1
}

. /etc/os-release
if [[ "${VERSION_CODENAME}" != "noble" ]]; then
  echo "This script is for Ubuntu 24.04 (noble); found ${VERSION_CODENAME}." >&2
  exit 1
fi

step "1/6 System update and base tools"
apt_update
apt-get -y upgrade
apt-get install -y curl ca-certificates gnupg software-properties-common locales \
  git htop nano usbutils net-tools
add-apt-repository -y universe
locale-gen en_US en_US.UTF-8
update-locale LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8

step "2/6 ROS 2 apt source"
if ! dpkg -s ros2-apt-source >/dev/null 2>&1; then
  ROS_APT_SOURCE_VERSION="$(curl -fsSL https://api.github.com/repos/ros-infrastructure/ros-apt-source/releases/latest \
    | grep -F '"tag_name"' | awk -F'"' '{print $4}')"
  curl -fL -o /tmp/ros2-apt-source.deb \
    "https://github.com/ros-infrastructure/ros-apt-source/releases/download/${ROS_APT_SOURCE_VERSION}/ros2-apt-source_${ROS_APT_SOURCE_VERSION}.${VERSION_CODENAME}_all.deb"
  dpkg -i /tmp/ros2-apt-source.deb
fi

step "3/6 ROS 2 Jazzy (ros-base, no GUI) + dev tools"
apt_update
apt-get install -y ros-jazzy-ros-base ros-dev-tools
if [[ ! -f /etc/ros/rosdep/sources.list.d/20-default.list ]]; then
  rosdep init
fi
sudo -u "$TARGET_USER" rosdep update

step "4/6 Docker Engine (official repo)"
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
  > /etc/apt/sources.list.d/docker.list
apt_update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker

step "5/6 User groups (docker, serial ports for ESP32/GPS, cameras)"
usermod -aG docker,dialout,video "$TARGET_USER"

step "6/6 Shell environment for $TARGET_USER"
BASHRC="$TARGET_HOME/.bashrc"
MARK="# >>> husky-box ROS 2 >>>"
if ! grep -qF "$MARK" "$BASHRC"; then
  cat >> "$BASHRC" <<EOF

$MARK
source /opt/ros/jazzy/setup.bash
export ROS_DOMAIN_ID=$ROS_DOMAIN_ID_VALUE
# <<< husky-box ROS 2 <<<
EOF
  chown "$TARGET_USER":"$TARGET_USER" "$BASHRC"
fi

echo
echo "Done. Log out and back in (or reconnect SSH) so the new groups and .bashrc apply."
echo "ROS 2: $(dpkg -s ros-jazzy-ros-base 2>/dev/null | grep '^Version' || echo missing)"
echo "Docker: $(docker --version)"
