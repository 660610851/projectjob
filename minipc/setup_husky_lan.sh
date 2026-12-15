#!/usr/bin/env bash
# Give the mini PC a fixed IP on the Ethernet cable to the Husky onboard PC.
# The Husky (Clearpath A200, ROS1 Noetic) has a fixed LAN IP 192.168.131.1/24; its Wi-Fi IP changes,
# so use this cable instead. Creates the NetworkManager profile "husky-lan":
#   mini PC <port> = 192.168.131.10/24, no gateway (internet stays on Wi-Fi), connects by itself.
# Also maps the Husky's hostname in /etc/hosts: its boot nodes advertise "cpr-a200-1068"
# (ROS_HOSTNAME is hard-coded in the Husky's /usr/sbin/ros-start), so ROS1 peers must resolve it.
# Run it:          sudo bash minipc/setup_husky_lan.sh            (port enp86s0)
# Other port:      sudo HUSKY_LAN_IFACE=enp87s0 bash minipc/setup_husky_lan.sh
# Safe to re-run: updates the profile in place.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0" >&2
  exit 1
fi

IFACE="${HUSKY_LAN_IFACE:-enp86s0}"
CON=husky-lan
MY_IP=192.168.131.10/24
HUSKY_IP=192.168.131.1
HUSKY_HOST=cpr-a200-1068

if ! nmcli -t -f DEVICE device status | grep -qx "$IFACE"; then
  echo "No network port named $IFACE. Ports:" >&2
  nmcli device status >&2
  echo "Re-run with HUSKY_LAN_IFACE=<ethernet port>." >&2
  exit 1
fi

settings=(
  connection.interface-name "$IFACE"
  ipv4.method manual
  ipv4.addresses "$MY_IP"
  ipv4.gateway ""
  ipv4.never-default yes
  ipv6.method disabled
  connection.autoconnect yes
  connection.autoconnect-priority 100
)

if nmcli -t -f NAME connection show | grep -qx "$CON"; then
  nmcli connection modify "$CON" "${settings[@]}"
  echo "Updated profile $CON."
else
  nmcli connection add type ethernet con-name "$CON" ifname "$IFACE" "${settings[@]}"
  echo "Added profile $CON."
fi

# /etc/hosts: one line for the Husky, replaced if it is already there.
if grep -qE "^[^#]*[[:space:]]${HUSKY_HOST}([[:space:]]|\$)" /etc/hosts; then
  sed -i -E "/^[^#]*[[:space:]]${HUSKY_HOST}([[:space:]]|\$)/c\\${HUSKY_IP} ${HUSKY_HOST}" /etc/hosts
else
  echo "${HUSKY_IP} ${HUSKY_HOST}" >> /etc/hosts
fi
echo "/etc/hosts: ${HUSKY_IP} ${HUSKY_HOST}"

if nmcli connection up "$CON" >/dev/null 2>&1; then
  echo "$CON is up on $IFACE ($MY_IP)."
  if ping -c 3 -W 1 "$HUSKY_IP" >/dev/null; then
    echo "Husky answers at $HUSKY_IP:  ssh administrator@$HUSKY_IP"
  else
    echo "No answer from $HUSKY_IP yet: is the Husky on and the cable in its computer's port?"
  fi
else
  echo "Could not bring $CON up now (cable unplugged?). It connects by itself when the cable is in."
fi
