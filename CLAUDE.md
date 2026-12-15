# CLAUDE.md

Context for Claude Code sessions working on this repository. Read `README.md` for the full project description.

## Project

Senior project: a sensor box on a Clearpath Husky A200. A mini PC on the robot reads 3 cameras, GPS and an ESP32 (camera servo), runs object/road detection and decision-making, and talks to the Husky's onboard PC. An operator laptop shows a realtime web dashboard.

```
[Laptop: dashboard]  <-WiFi->  [Mini PC: ROS 2 Jazzy]  <-LAN->  [Husky onboard PC: ROS1 Noetic]
```

## Fixed facts (do not change without asking)

- Mini PC: MSI Cubi NUC AI (Core Ultra 7 155H, 16 GB), Ubuntu 24.04 LTS (`noble`), dual boot with Windows.
- Hostname `husky-box`, user `husky`, reachable as `husky-box.local` (avahi) over the phone hotspot.
- ROS 2 **Jazzy** (`ros-base`, headless, no GUI packages) on the mini PC. `ROS_DOMAIN_ID=42` everywhere (mini PC, laptop, dashboard).
- Husky onboard PC runs ROS1 **Noetic**; it is reached through a ROS1 <-> ROS2 relay (`husky_ros1_relay`) that runs **natively** on the mini PC (ROS 2 package in `ros2_ws`, systemd service, no Docker) and talks to the Husky's ROS1 rosbridge over the LAN. Fallback only if the relay fails on the robot: `ros1_bridge` in Docker.
- Husky onboard PC: hostname `cpr-a200-1068`, Ubuntu 20.04, user `administrator`, fixed LAN IP `192.168.131.1/24` (its Wi-Fi IP changes: do not use it). Mini PC port `enp86s0` is cabled to it as `192.168.131.10/24` (NetworkManager profile `husky-lan`, no gateway). Its base, LiDAR and rosbridge (port 9090) start from `ros.service` (robot_upstart, launch files in `/etc/ros/noetic/ros.d/`, incl. our `rosbridge.launch`; tested after a reboot); `/usr/sbin/ros-start` hard-codes `ROS_HOSTNAME=cpr-a200-1068`, so the mini PC maps that name in `/etc/hosts`; `husky_core.service` is a failing duplicate. Never put the Husky password in the repo.
- Never suggest `do-release-upgrade`: Jazzy requires Ubuntu 24.04.
- User `husky` is in groups `docker`, `dialout` (serial: ESP32, GPS) and `video` (camera).

## Repository layout

- `README.md`: project overview, mini PC setup, BIOS notes, progress checklist.
- `docs/ai-decision.md`: AI perception (people + obstacles) and rule-based decision design; safety layer always overrides AI.
- `docs/architecture.md`: system design and roadmap (waypoint navigation, WebRTC video, telemetry, Tailscale for remote access). Follow it; update it when the design changes.
- `dashboard/`: operator web dashboard (React + TypeScript + Vite, react-leaflet, roslibjs). Mock data source by default (`VITE_SOURCE=mock|ros`). ROS topic names in `dashboard/src/data/rosTopics.ts`, theme tokens in `dashboard/src/styles/theme.css`. Check with `npm run build`, `npm run lint` and `npm test`. See `dashboard/README.md`.
- `.claude/agents/`: project subagents. `ux-ui-designer` for dashboard UI/UX work, `ros-engineer` for ROS 2 / robot-side work. Delegate to them for work in their area.
- `ros2_ws/`: ROS 2 Jazzy colcon workspace for the mini PC. `src/husky_teleop_safety`: keyboard teleop safety chain (teleop limiter, link watchdog + STOP latch, `twist_mux` config, AI speed gate); contract in `docs/teleop.md`. `src/husky_ros1_relay`: ROS1 (Husky) <-> ROS 2 relay over the Husky's rosbridge (`/status`, `/odometry/filtered`, `/husky/diagnostics` in; `/husky/cmd_vel` out to the Husky `/cmd_vel`; link state `/husky/relay_state`); pure-Python logic tested with plain pytest; design in `docs/ros1-bridge.md`. `src/husky_msgs`: ROS 2 copy of the Husky's `HuskyStatus.msg`. Check with `colcon build` and `colcon test`.
- `docs/startup.md`: start-up checklist for a session (what starts by itself, rosbridge on the Husky, SSH tunnel, dashboard `.env.local`, troubleshooting, shutdown). Keep it current when start-up changes.
- `docs/ros1-bridge.md`: ROS1 (Husky) <-> ROS 2 bridge design: options compared, chosen relay over the Husky's ROS1 rosbridge (`husky_ros1_relay`, written, not yet tested on the robot), topic list, relay behaviour, networking, boot services, on-robot test plan (section 6). Fallback `ros1_bridge` in Docker.
- `docs/teleop.md`: keyboard teleop (Manual mode) contract between dashboard and robot, safety chain, keyboard map, on-robot test procedure.
- `video/`: go2rtc config example and guide for the three USB webcams (front, left, right). `video/setup_go2rtc.sh` installs go2rtc on the mini PC as a systemd service (`go2rtc.service`, starts at boot); run with `sudo bash video/setup_go2rtc.sh`. Tested on the mini PC (service starts at boot) with two cameras (front, left) on their own USB ports, named by `/dev/v4l/by-id/`, H.264 encoded on Intel Quick Sync (`#hardware=vaapi`, ~73% to <10% CPU per camera): WebRTC plays smoothly in go2rtc and in the dashboard. Third camera and a USB hub not tested yet.
- `laptop/`: scripts for the operator laptop (Linux, no sudo). `setup_ssh.sh` (once: `~/.ssh/config` hosts `husky-box` and `husky-a200` via ProxyJump, SSH key copied to both); `start_session.sh [robot|mock]` (checks, starts rosbridge on the Husky, SSH tunnel to localhost:9090, `npm run dev` with VITE_* set from the script, which win over `.env.local`). Tested on the laptop against the robot (both scripts; telemetry and cameras live, link ~730 ms over the phone hotspot); mock mode tested in the cloud.
- `minipc/setup_husky_lan.sh`: NetworkManager profile `husky-lan` for the mini PC <-> Husky cable (tested: ping and SSH work, also from the laptop via `ProxyJump`). Run with `sudo bash minipc/setup_husky_lan.sh`.
- `minipc/setup_ros_services.sh`: systemd units for the mini PC ROS 2 nodes, run as `husky` with `ROS_DOMAIN_ID=42` (`husky-ros1-relay` by default; `rosbridge`, `teleop-safety` by name; `--remove`). Run with `sudo bash minipc/setup_ros_services.sh` after `colcon build`. Dry-run in a container only; not yet run on the mini PC.
- `minipc/setup_minipc.sh`: one-time, idempotent setup of the mini PC (system update, ROS 2 Jazzy, Docker, groups, `.bashrc`). Run with `sudo bash minipc/setup_minipc.sh`.
- `.gitattributes`: forces LF line endings for `*.sh` (scripts are edited on Windows too).

## Conventions

- Shell scripts: `bash`, `set -euo pipefail`, safe to re-run, LF line endings.
- Scripts and code run on the mini PC itself; this cloud session cannot reach the robot, so hardware steps must be tested by the user.
- Keep the README "Progress" checklist up to date when a milestone is done.
- Docs and comments in English; the user may write to Claude in Thai.
- Dashboard UI follows the "Field Daylight" rules: no gradients, blur, glow or emoji; 1px borders on a 4px grid; one accent colour only for the active/next item; status colour always paired with text; WCAG AA contrast in both themes.

## Status / next steps

Full roadmap in `docs/architecture.md`. Key decisions: robot navigates on board (robot_localization + Nav2 GPS waypoints); video via GStreamer + Intel Quick Sync H.264 + WebRTC (go2rtc/MediaMTX), never ROS images across the network; telemetry via foxglove_bridge/rosbridge WebSocket; remote access via Tailscale; no raw DDS over the internet; link watchdog stops the robot; AI only for perception, decisions are rules, and AI can only slow or stop the robot (never overrides safety).

- [x] Mini PC: Ubuntu dual boot, headless SSH, ROS 2 Jazzy, Docker
- [ ] ROS1 <-> ROS2 bridge to the Husky onboard PC: relay written (`ros2_ws/src/husky_ros1_relay` + `husky_msgs`, systemd unit via `minipc/setup_ros_services.sh`), unit tested and built/tested in a `ros:jazzy` container against a fake rosbridge; not yet tested on the robot (`docs/ros1-bridge.md` section 6). Until then the dashboard's SSH-tunnel path to the Husky's rosbridge stays the working path
- [ ] GPS, IMU, 3 cameras and ESP32 servo nodes (ROS 2); dashboard already shows all 3 cameras (front, left, right USB webcams)
- [ ] Tailscale on mini PC and laptop
- [x] Dashboard v1 (mock data): map, waypoints, video player, telemetry, STOP
- [x] Dashboard Manual mode: Auto | Manual switch, keyboard teleop (mock robot drivable), `/teleop/state` panel (`docs/teleop.md`); not yet tested against the robot
- [ ] Dashboard real-robot integration: rosbridge, go2rtc, robot-side mission node + heartbeat watchdog. Done so far: live cameras (go2rtc) and live Husky telemetry (battery, speed, link) straight from the Husky's ROS1 rosbridge with `VITE_ROS_VERSION=1` over an SSH tunnel (test path, `dashboard/README.md`)
- [ ] Nav2 GPS waypoint following + click-to-go
- [ ] Safety: link watchdog, stop button
- [ ] Keyboard teleop (Manual mode): robot side written and unit tested (`ros2_ws/src/husky_teleop_safety`, `docs/teleop.md`), dashboard side done (Manual mode); not yet tested on the robot
- [ ] AI perception (people + obstacles, YOLO/OpenVINO) + rule-based decision node + speed gate; dashboard overlays and decision log (`docs/ai-decision.md`)
