#!/usr/bin/env bash
# Install go2rtc on the mini PC as a systemd service, so the camera streams start at boot.
# Installs: v4l-utils + ffmpeg, the Intel VA-API driver (Quick Sync H.264 encoding), the go2rtc
# binary in ~/go2rtc, a starter go2rtc.yaml (only if there is none yet), the go2rtc.service unit,
# and opens the go2rtc ports if ufw is active.
# Run it from the repo:   sudo bash video/setup_go2rtc.sh
# Safe to re-run: keeps your go2rtc.yaml and binary, rewrites the unit and restarts the service.
# Update go2rtc to the latest release:   sudo GO2RTC_UPDATE=1 bash video/setup_go2rtc.sh
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0" >&2
  exit 1
fi

TARGET_USER="${SUDO_USER:-husky}"
TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
INSTALL_DIR="${TARGET_HOME}/go2rtc"
BIN="${INSTALL_DIR}/go2rtc_linux_amd64"
CONFIG="${INSTALL_DIR}/go2rtc.yaml"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXAMPLE="${SCRIPT_DIR}/go2rtc.example.yaml"
URL="https://github.com/AlexxIT/go2rtc/releases/latest/download/go2rtc_linux_amd64"
UNIT=/etc/systemd/system/go2rtc.service
export DEBIAN_FRONTEND=noninteractive

step() { echo; echo "=== $* ==="; }

step "1/5 Tools (v4l-utils, ffmpeg, Intel VA-API driver)"
# intel-media-va-driver-non-free + vainfo: Quick Sync H.264 encoding for #hardware=vaapi.
apt-get install -y v4l-utils ffmpeg curl intel-media-va-driver-non-free vainfo

step "2/5 go2rtc binary in ${INSTALL_DIR}"
install -d -o "$TARGET_USER" -g "$TARGET_USER" "$INSTALL_DIR"
if [[ ! -x "$BIN" || "${GO2RTC_UPDATE:-0}" == "1" ]]; then
  tmp="$(mktemp)"
  curl -fL --retry 5 --retry-delay 5 -o "$tmp" "$URL"
  install -m 755 -o "$TARGET_USER" -g "$TARGET_USER" "$tmp" "$BIN"
  rm -f "$tmp"
  echo "Downloaded $("$BIN" -version 2>/dev/null | head -1 || echo go2rtc)"
else
  echo "Already installed (set GO2RTC_UPDATE=1 to download the latest release)."
fi

step "3/5 Config ${CONFIG}"
if [[ -f "$CONFIG" ]]; then
  echo "Keeping the existing config."
else
  install -m 644 -o "$TARGET_USER" -g "$TARGET_USER" "$EXAMPLE" "$CONFIG"
  echo "Copied the example config."
fi
if grep -q 'REPLACE-' "$CONFIG"; then
  echo "NOTE: ${CONFIG} still has REPLACE-... camera paths. Put in your own from"
  echo "      ls -l /dev/v4l/by-path/  then:  sudo systemctl restart go2rtc"
fi

step "4/5 Groups and firewall"
# video: open the webcams; render: Intel Quick Sync encoding (#hardware=vaapi).
for g in video render; do
  if getent group "$g" >/dev/null; then usermod -aG "$g" "$TARGET_USER"; fi
done
if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  ufw allow 1984/tcp    # go2rtc web page and API
  ufw allow 8555/tcp    # WebRTC over TCP
  ufw allow 8555/udp    # WebRTC over UDP
else
  echo "ufw not active, nothing to open."
fi

step "5/5 systemd service"
cat > "$UNIT" <<EOF
[Unit]
Description=go2rtc camera streams (front, left, right)
After=network-online.target
Wants=network-online.target

[Service]
User=${TARGET_USER}
WorkingDirectory=${INSTALL_DIR}
ExecStart=${BIN} -config ${CONFIG}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable go2rtc
systemctl restart go2rtc
sleep 2
systemctl --no-pager --lines=5 status go2rtc || true
if ! grep -q 'hardware=vaapi' "$CONFIG"; then
  echo
  echo "TIP: encode on Intel Quick Sync instead of the CPU: add #hardware=vaapi after #video=h264"
  echo "     on each stream in ${CONFIG}, then  sudo systemctl restart go2rtc"
  echo "     (check first: curl -s http://localhost:1984/api/ffmpeg/hardware shows h264 vaapi OK)"
fi

echo
echo "Done. go2rtc starts at every boot."
echo "  Web page:  http://$(hostname).local:1984"
echo "  Logs:      journalctl -u go2rtc -f"
echo "  New config: edit ${CONFIG}, then  sudo systemctl restart go2rtc"
