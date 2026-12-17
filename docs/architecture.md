# System architecture and plan

How the sensor box lets an operator, on any network, click waypoints on a map and have the Husky drive to them, while watching live video and robot telemetry.

**Core principle:** the robot thinks and drives on board. The operator laptop only sends high-level commands (a list of waypoints, start/stop) and receives video and data. A slow or dropped internet link never leaves the robot without control.

## Overview

```
[Laptop: dashboard]                                        [On the robot]
  map (click waypoints)               ┌──────────────── Sensor box ─────────────────┐
  live video + telemetry  <─ internet ─>  4G/5G router ── Mini PC (ROS 2 Jazzy)     │
         ▲                 (VPN)      │                   ├─ GPS, IMU, 3 cameras    │
         └─ home / phone network      │                   ├─ Nav2: plan + follow    │
                                      │                   └─ video + data to dash   │
                                      └────────────────────────┬────────────────────┘
                                                               │ LAN (robot router)
                                                   Husky onboard PC (ROS1 Noetic)
                                                   motors, odometry, battery
```

| Machine | Runs |
|---|---|
| Mini PC (`husky-box`) | ROS 2 Jazzy: sensor drivers, `robot_localization`, Nav2, detection, ROS1<->ROS2 relay ([section 8](#8-ros1-bridge-to-the-husky)), `foxglove_bridge` or `rosbridge`, video streaming (GStreamer + go2rtc/MediaMTX), Tailscale |
| Husky onboard PC | ROS1 Noetic: Clearpath base driver (motors, odometry, battery, e-stop status), rosbridge (port 9090, used by the relay) |
| Laptop | Web dashboard in a browser, Tailscale; Foxglove for debugging |

## 1. Click-to-go waypoint navigation

Flow:

1. The operator clicks points on the dashboard map (Leaflet). The dashboard sends the list of lat/lon waypoints to the mini PC.
2. `robot_localization` fuses GPS, IMU and Husky wheel odometry (`ekf_node` + `navsat_transform_node`) into a pose in a local map frame.
3. Nav2's GPS waypoint following (`follow_gps_waypoints`) converts the waypoints to map poses and drives through them in order.
4. Nav2 publishes `cmd_vel`. After the safety chain, the bridge forwards it to the Husky base driver on ROS1 ([section 8](#8-ros1-bridge-to-the-husky)).

Hardware requirements and notes:

- **Heading source is required.** GPS alone gives position, not heading. Use an IMU with magnetometer (the Husky's own IMU if fitted), or a dual-antenna GPS.
- **GPS accuracy.** Standard GPS is off by 2-5 m: fine for open fields only. For narrow paths use **RTK GPS** (e.g. u-blox ZED-F9P with an NTRIP correction service): centimetre level.
- **Obstacles.** Without a lidar or depth camera the robot drives straight between waypoints and avoids nothing. Add one before using it near people or objects; Nav2 then uses it in its costmaps.
- **Safety.** A physical e-stop on the robot, a stop button on the dashboard, and a **link watchdog**: if no heartbeat from the dashboard for N seconds (e.g. 2-3 s), the robot stops (or finishes the current waypoint and holds, configurable).

## 2. Live video

Target: **720p-1080p at 30 fps with 0.15-0.4 s latency** over 4G/5G.

| Method | Smoothness | Latency | Use |
|---|---|---|---|
| **WebRTC + hardware H.264** (chosen) | 30 fps (60 on good links) | 0.15-0.4 s | Production |
| MJPEG (`web_video_server`) | 5-15 fps, stutters on weak links | 0.5-2 s | Early testing only |
| Images over rosbridge | 2-10 fps | > 1 s | Do not use |
| HLS / RTMP live streaming | Smooth | 5-30 s | Unusable for driving |

Bandwidth: 720p30 ≈ 2-4 Mbps (recommended), 1080p30 ≈ 4-8 Mbps.

**Three cameras: front, left and right**, plain USB webcams (go2rtc stream names `front`, `left`, `right`). Each is its own go2rtc stream.

USB webcam notes:

- Capture in **MJPEG** (e.g. 1280×720 at 30 fps), not raw YUYV: raw 720p from three cameras overflows a USB 2.0 controller, MJPEG does not. Check modes with `v4l2-ctl --list-formats-ext -d /dev/videoN`.
- Spread the cameras over different USB ports (ideally different controllers; see `lsusb -t`) and use a powered hub only if needed.
- `/dev/video*` numbers change between boots: open cameras by their stable path, `/dev/v4l/by-path/...` (fixed per physical port, works even for identical webcams) or `/dev/v4l/by-id/...`, and label which port is front, left and right.
- Decode MJPEG and re-encode to H.264 on Intel Quick Sync (VA-API) so the CPU stays free for detection; three 720p30 encodes are well within the iGPU's capacity. Over 4G, three full streams add up (3 × 720p ≈ 6-12 Mbps), so each camera also gets a low-resolution stream (`<name>_lo`, e.g. 480×270, 15 fps, ~300 kbps): the dashboard plays the large view at full quality and the two small views from the `_lo` streams (≈ 3-4.5 Mbps in total).

Pipeline on the mini PC (per camera):

```
camera (USB 3, MJPEG/H.264, 30-60 fps)
  └─ GStreamer ── tee ─┬─ ROS 2 image topic ─> detection (local only)
                       └─ H.264 encode on Intel Quick Sync (VA-API)
                            low latency: no B-frames, keyframe every 1-2 s, CBR
                            └─ go2rtc / MediaMTX ─> WebRTC ─> browser
                       └─ (optional) low-res H.264 ─> go2rtc stream <name>_lo
```

Rules:

- Keep video **out of ROS across the network**. ROS image topics stay on the robot for detection; the operator gets the WebRTC stream.
- Prefer keeping the frame rate over resolution when bandwidth drops (WebRTC adapts bitrate automatically).
- Expect short blur or stutter on cell tower handovers while moving; WebRTC recovers on its own.

## 3. Telemetry

Shown on the dashboard, over `foxglove_bridge` or `rosbridge` (WebSocket) with `roslibjs`:

- From the Husky (via bridge): battery, speed, distance travelled, motor/driver status, temperatures, e-stop state.
- From the mini PC: GPS position and fix quality (incl. RTK status), heading, current/next waypoint, Nav2 state, detection results, CPU/temperature, 4G/5G signal strength.

Send telemetry at modest rates (1-10 Hz) to keep bandwidth low.

## 4. Working across different networks

A 4G/5G SIM is normally behind carrier-grade NAT (no public IP), so the laptop cannot connect to the robot directly.

| Option | Effort | Notes |
|---|---|---|
| **Tailscale** (chosen) | Very easy | Install on mini PC and laptop; both get stable private IPs and see each other through CGNAT. SSH, dashboard and video all work. Free tier is enough. |
| ZeroTier | Easy | Same idea. |
| Cloud relay (VPS + WebSocket/MQTT) | Medium | Robot connects out to a server; anyone with the URL can view. Needs a rented server. |
| Port forwarding | Usually impossible | Blocked by CGNAT. |

Rules:

- **Do not run raw ROS 2 DDS across the internet.** DDS relies on multicast, which VPNs handle badly, and it is bandwidth heavy. All ROS stays on the robot; the dashboard talks WebSocket (telemetry, commands) and WebRTC (video) to the mini PC's Tailscale IP. If ROS 2 across networks is ever needed, use Zenoh (`rmw_zenoh`).
- Check `tailscale status` shows a **direct** connection, not `relay` (DERP); relayed links add latency and limit bandwidth.
- Joystick teleop over the internet is laggy and unsafe: use waypoints as the main control, joystick only at low speed and always behind the link watchdog.

Network hardware:

- Mini PC to router by **Ethernet**, not WiFi.
- Mini PC to Husky onboard PC by its **own Ethernet cable** (the mini PC has two ports): `enp86s0` = `192.168.131.10/24` (no gateway) to the Husky at its fixed `192.168.131.1`, set up by `minipc/setup_husky_lan.sh`. Robot control traffic (ROS1 bridge) never shares the WiFi or video link. The second port `enp87s0` is for the robot router. The laptop reaches the Husky only through the mini PC (SSH `ProxyJump`).
- Router with an **external antenna** mounted high on the robot; prefer **5G** where available (much faster upload).
- Measure upload speed where the robot will operate: at least 5 Mbps for smooth 720p.

## 5. Dashboard

Decision: a **web app** in `dashboard/`, opened in any browser (laptop or phone) over Tailscale.

- **React + TypeScript + Vite**, built to static files and **served from the mini PC** (port 8080, Caddy or `npx serve`). Nothing to install on the operator side.
- **Leaflet** (`react-leaflet`) with OpenStreetMap tiles for the mission map: click to add waypoints, drag to move, robot marker, driven trail.
- **roslibjs** over the rosbridge WebSocket for telemetry and commands. Topic names live in one file (`dashboard/src/data/rosTopics.ts`). Missions go to a small robot-side mission node as JSON (`/dashboard/mission_cmd`), which drives Nav2 `follow_gps_waypoints`. The dashboard publishes `/dashboard/heartbeat` at 2 Hz for the robot-side link watchdog, `/dashboard/stop` on STOP (latches the robot's stop lock; a zero `cmd_vel` is still sent but no longer reaches the Husky) and `/dashboard/resume` to clear it.
- **Auto | Manual** switch in the status bar. Manual pauses a running mission and enables keyboard driving (W/A/S/D or arrows, Shift faster, Space STOP): `/dashboard/teleop/cmd_vel` at 20 Hz only while a key is held, 3 zeros on release, `/dashboard/mode` on change and every 1 s, `/teleop/state` shown in a Manual drive panel. The mode is remembered across reloads; Auto never restarts the mission by itself. Limits are enforced on the robot ([section 7](#7-keyboard-teleop-manual-mode), [teleop.md](teleop.md)); phones show the panel read-only (no touch driving).
- **Video**: all three cameras at once, one large view plus two small views (click a small view, or use the Front | Left | Right selector, to make it large). Each view is a WebRTC player that talks to go2rtc (`/api/webrtc?src=` or WHEP); cameras are configured with `VITE_CAMERAS`, low-res streams for the small views with `VITE_GO2RTC_THUMB_SUFFIX`. It never shows video sent over ROS.
- A **mock data source** (the default) simulates the robot so the UI can be developed and demonstrated without hardware.
- **"Field Daylight" theme**: dense instrument-style layout, IBM Plex Sans/Mono (self-hosted), a light theme for sunlight readability plus a matching warm-graphite dark mode, and WCAG AA contrast. STOP is always visible and bound to the Space key.

## 6. AI perception and decisions

The robot detects **people and obstacles** in its three cameras with AI (YOLO + a free-space check,
OpenVINO on the Core Ultra NPU/iGPU) and a rule-based decision node turns detections into continue /
slow / stop / ask-the-operator. The decision node only scales speed through a gate after `twist_mux`
(so it also applies to keyboard teleop); STOP, the link watchdog and e-stop act as `twist_mux` locks
and in the gate itself and never depend on AI. Full design, rules,
topics and evaluation plan: [ai-decision.md](ai-decision.md).

## 7. Keyboard teleop (Manual mode)

The dashboard has an **Auto | Manual** switch. In Manual the operator drives with W/A/S/D or the
arrow keys (Shift faster, Space STOP). Robot-side package `ros2_ws/src/husky_teleop_safety`:
`teleop_limiter` (mode gate, speed and acceleration limits enforced on the robot, 0.5 s command
timeout), `link_watchdog` (heartbeat lock, latched STOP, Manual-mode lock that blocks Nav2),
`twist_mux` (teleop priority 100 over Nav2 priority 10) and the AI `speed_gate` after it, then the
ROS1 bridge. Contract, data flow, parameters and the on-robot test procedure:
[teleop.md](teleop.md).

## 8. ROS1 bridge to the Husky

The Husky onboard PC runs ROS1 Noetic; the mini PC runs ROS 2 Jazzy, which has no official
`ros1_bridge` and cannot install ROS1. Decision (design, not built yet): a small project relay node,
`husky_ros1_relay` (`rclpy`), talks to the **Husky's own ROS1 rosbridge** (`ws://192.168.131.1:9090`)
over the LAN cable for a fixed list of topics. No ROS1 runs on the mini PC and only TCP 9090 crosses
the cable.

| ROS 2 (mini PC) | Direction | ROS1 (Husky) | Notes |
|---|---|---|---|
| `/husky/cmd_vel` | → | `/cmd_vel` | `speed_gate` output into the Husky's `twist_mux` (`external`, priority 1); Clearpath joystick keeps priority |
| `/status` | ← | `/status` | `husky_msgs/HuskyStatus`: battery, temperatures, e-stop |
| `/odometry/filtered` | ← | `/odometry/filtered` | Husky EKF, 10 Hz for the dashboard |
| `/husky/diagnostics` | ← | `/diagnostics` | optional |

If the relay, the cable or the Husky's rosbridge fails, no command reaches the Husky and its own
controller timeout (0.25 s, to confirm) stops it. Fallback if the relay is too slow or unstable on
the robot: `ros1_bridge parameter_bridge` in Docker (Jazzy + Noetic in one `ubuntu:noble` image), same
topic names. The relay itself runs natively (systemd, no Docker), as decided with the user. Options compared, networking, boot services and the on-robot test
plan: [ros1-bridge.md](ros1-bridge.md).

## Roadmap

1. [ ] ROS1<->ROS2 bridge: mini PC can drive the Husky (`cmd_vel`) and read battery and odometry. Design: relay over the Husky's rosbridge ([ros1-bridge.md](ros1-bridge.md)).
2. [ ] Sensor nodes: GPS, IMU, 3 cameras (go2rtc streams + `_lo` streams); ESP32 camera servo. GPS: `husky_gps` (NEO-M8N, `nmea_navsat_driver`, `/fix`), see [gps.md](gps.md).
3. [ ] Tailscale on mini PC and laptop.
4. [x] Dashboard v1 (mock data): map with robot position, waypoints, video player (WebRTC), telemetry, STOP. See `dashboard/README.md`.
   - [ ] Dashboard on the real robot: rosbridge, go2rtc, robot-side mission and watchdog nodes.
5. [ ] `robot_localization` + Nav2 GPS waypoint following; click-to-go on the dashboard map.
6. [ ] Safety: link watchdog, dashboard stop button, e-stop status.
   - [x] Robot-side teleop safety chain written and unit tested (`husky_teleop_safety`, [teleop.md](teleop.md)); not yet tested on the robot.
7. [ ] AI perception and decisions (people + obstacles): perception node, decision node, speed gate + `twist_mux`, dashboard overlays and decision log, evaluation. See `docs/ai-decision.md`.
8. [ ] Optional upgrades: RTK GPS; lidar or depth camera for obstacle avoidance.

## Open questions

- Does this Husky have an IMU and/or lidar fitted?
- Which GPS module (standard or RTK)? Today: standard u-blox NEO-M8N (2-5 m); RTK still an option.
- Which of the three cameras (if any) is on the ESP32 servo?
- Which router (4G or 5G SIM, external antenna)?
- ROS1 relay: Husky `twist_mux` inputs and timeouts, `HuskyStatus` fields and topic rates to confirm on the robot ([ros1-bridge.md](ros1-bridge.md#7-unsure--to-verify-on-the-hardware)).
