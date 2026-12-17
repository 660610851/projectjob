#!/usr/bin/env bash
# Start a working session from the operator laptop in one command (see docs/startup.md).
#   bash laptop/start_session.sh          real robot: Husky telemetry + cameras
#   bash laptop/start_session.sh mock     simulated robot + real cameras (no Husky needed)
#   bash laptop/start_session.sh minipc   mini PC alone (no Husky): live GPS from the mini PC's
#                                          ROS 2 rosbridge (ws://husky-box.local:9090) + cameras;
#                                          start it on the mini PC first (docs/gps.md):
#                                          ros2 launch husky_gps gps_dashboard.launch.py
# Real-robot mode:
#   1. checks the mini PC (husky-box) and the Husky (husky-a200) answer over SSH
#   2. makes sure rosbridge runs on the Husky with the LAN IP (restarts a stale one on port 9090)
#   3. opens the SSH tunnel localhost:9090 -> Husky rosbridge (closed again when you quit)
#   4. checks go2rtc, then runs the dashboard (npm run dev) at http://localhost:5173
# Needs laptop/setup_ssh.sh once (SSH config + keys). Quit with Ctrl+C.
set -euo pipefail

MODE="${1:-robot}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DASH="$REPO/dashboard"
MINIPC=husky-box
MINIPC_HOST=husky-box.local
HUSKY=husky-a200
GO2RTC_URL=http://husky-box.local:1984
PORT=9090
SOCK="${XDG_RUNTIME_DIR:-/tmp}/husky-rosbridge-tunnel.sock"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10)

step() { echo; echo "=== $* ==="; }
die() { echo "ERROR: $*" >&2; exit 1; }

case "$MODE" in
  robot|mock|minipc) ;;
  *) die "Unknown mode '$MODE'. Use: start_session.sh [robot|mock|minipc]" ;;
esac

step "Checks on this laptop"
command -v node >/dev/null || die "Node.js not found. Install Node 22 (see dashboard/README.md)."
node_major="$(node -p 'process.versions.node.split(".")[0]')"
(( node_major >= 22 )) || die "Node $(node -v) is too old; the dashboard needs Node 22 or newer."
if [[ ! -d "$DASH/node_modules" ]]; then
  (cd "$DASH" && npm install)
fi
echo "Node $(node -v), dashboard dependencies present."

if [[ "$MODE" == robot ]]; then
  ssh -G "$HUSKY" 2>/dev/null | grep -qi '^proxyjump husky-box' \
    || die "SSH host $HUSKY is not set up. Run once: bash laptop/setup_ssh.sh"

  step "1/4 Mini PC and Husky"
  ssh "${SSH_OPTS[@]}" "$MINIPC" true 2>/dev/null \
    || die "Cannot reach the mini PC ($MINIPC). Is it on, and is this laptop on the same phone hotspot?"
  echo "Mini PC answers."
  ssh "${SSH_OPTS[@]}" "$HUSKY" true 2>/dev/null \
    || die "Mini PC is up but the Husky does not answer. Husky on? LAN cable in the mini PC's enp86s0? (on the mini PC: ping -c 3 192.168.131.1)"
  echo "Husky answers."

  step "2/4 rosbridge on the Husky"
  # Runs on the Husky. ROS env is set here explicitly: ~/.bashrc is not read by non-interactive SSH.
  ssh "${SSH_OPTS[@]}" "$HUSKY" bash -s <<'REMOTE'
set -u
source /opt/ros/noetic/setup.bash
if [ -f ~/husky_ws/devel/setup.bash ]; then source ~/husky_ws/devel/setup.bash; fi
export ROS_MASTER_URI=http://127.0.0.1:11311
unset ROS_HOSTNAME
export ROS_IP=192.168.131.1

running() { rosnode list 2>/dev/null | grep -qx /rosbridge_websocket; }

if ! rostopic list >/dev/null 2>&1; then
  echo "ROS master on the Husky does not answer (husky_core not up yet?). Wait a minute and retry." >&2
  exit 1
fi
if running; then
  echo "rosbridge already running."
  exit 0
fi
# Port 9090 held without a registered rosbridge node = a stale rosbridge (e.g. started at boot
# with an old IP). Only ever kill a rosbridge process.
pid="$(ss -ltnpH 'sport = :9090' 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)"
if [ -n "$pid" ]; then
  cmd="$(ps -o cmd= -p "$pid" || true)"
  case "$cmd" in
    *rosbridge*) echo "Stopping stale rosbridge (pid $pid)."; kill "$pid"; sleep 2 ;;
    *) echo "Port 9090 is used by something else: $cmd" >&2; exit 1 ;;
  esac
fi
setsid nohup roslaunch rosbridge_server rosbridge_websocket.launch > ~/rosbridge.log 2>&1 < /dev/null &
for _ in $(seq 1 30); do
  if running; then echo "rosbridge started (log: ~/rosbridge.log on the Husky)."; exit 0; fi
  sleep 1
done
echo "rosbridge did not start; see ~/rosbridge.log on the Husky." >&2
exit 1
REMOTE

  step "3/4 Tunnel localhost:$PORT -> Husky rosbridge"
  if ssh -S "$SOCK" -O check "$HUSKY" 2>/dev/null; then
    echo "Tunnel from an earlier run is still open; reusing it."
  else
    if ss -ltnH "sport = :$PORT" 2>/dev/null | grep -q .; then
      die "Port $PORT on this laptop is already in use (an old 'ssh -N -L 9090...' window?). Close it and retry."
    fi
    ssh "${SSH_OPTS[@]}" -f -N -M -S "$SOCK" -o ExitOnForwardFailure=yes \
      -L "127.0.0.1:$PORT:127.0.0.1:$PORT" "$HUSKY"
    trap 'ssh -S "$SOCK" -O exit "$HUSKY" >/dev/null 2>&1 || true; echo "Tunnel closed."' EXIT
    echo "Tunnel open."
  fi
fi

if [[ "$MODE" == minipc ]]; then
  step "1/2 ROS 2 rosbridge on the mini PC ($MINIPC_HOST:$PORT)"
  # Plain TCP check (bash /dev/tcp, no extra tools): rosbridge answers on the hotspot directly.
  if timeout 5 bash -c "exec 3<>/dev/tcp/$MINIPC_HOST/$PORT" 2>/dev/null; then
    echo "rosbridge answers."
  else
    die "Nothing answers on $MINIPC_HOST:$PORT. On the mini PC run: ros2 launch husky_gps gps_dashboard.launch.py (docs/gps.md). Same hotspot? ufw: sudo ufw allow 9090/tcp"
  fi
fi

if [[ "$MODE" == minipc ]]; then step "2/2 Cameras (go2rtc on the mini PC)"
elif [[ "$MODE" == robot ]]; then step "4/4 Cameras (go2rtc on the mini PC)"; else step "Cameras (go2rtc on the mini PC)"; fi
if code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$GO2RTC_URL/api/streams")" && [[ "$code" == 200 ]]; then
  echo "go2rtc answers at $GO2RTC_URL."
else
  echo "WARNING: go2rtc at $GO2RTC_URL does not answer; the video views will be empty."
fi

# Variables set here win over dashboard/.env.local (Vite rule), so .env.local is left untouched.
# VITE_CAMERAS still comes from .env.local (default front,left,right).
export VITE_GO2RTC_URL="$GO2RTC_URL"
if [[ "$MODE" == robot ]]; then
  export VITE_SOURCE=ros VITE_ROS_VERSION=1 VITE_ROSBRIDGE_URL="ws://localhost:$PORT"
elif [[ "$MODE" == minipc ]]; then
  export VITE_SOURCE=ros VITE_ROS_VERSION=2 VITE_ROSBRIDGE_URL="ws://$MINIPC_HOST:$PORT"
else
  export VITE_SOURCE=mock VITE_MOCK_VIDEO=true
fi

echo
echo "Dashboard: http://localhost:5173   (Ctrl+C to quit)"
cd "$DASH"
npm run dev
