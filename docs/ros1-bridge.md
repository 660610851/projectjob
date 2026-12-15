# ROS1 (Husky) <-> ROS 2 (mini PC) bridge

How the mini PC (ROS 2 Jazzy) reads the Husky's base topics and drives it, given that the Husky
onboard PC runs ROS1 Noetic. Status (December 2026): **relay written** (`ros2_ws/src/husky_ros1_relay`,
`ros2_ws/src/husky_msgs`, `minipc/setup_ros_services.sh`), unit tested, built and tested with
`colcon` in a `ros:jazzy` container and run there against a fake Husky rosbridge; **not yet tested on
the robot** (run [section 6](#6-test-plan-on-the-robot)). Part of [architecture.md](architecture.md);
the velocity chain that feeds it is in [teleop.md](teleop.md).

**Recommendation:** a small project-owned relay node, `husky_ros1_relay` (ROS 2 `rclpy`, on the
mini PC), that talks to the **Husky's own ROS1 rosbridge** (`ws://192.168.131.1:9090`, the one the
dashboard already reads today) for a fixed list of topics. Fallback: `ros1_bridge`
`parameter_bridge` in Docker (Noetic + Jazzy in one `ubuntu:noble` image).

```
Mini PC husky-box (ROS 2 Jazzy, domain 42)                  Husky cpr-a200-1068 (ROS1 Noetic)
                                                             roscore 127.0.0.1:11311
speed_gate ──> /husky/cmd_vel ──> [husky_ros1_relay]
                                        ║  WebSocket JSON, LAN enp86s0
/status, /odometry/filtered, <──────────╢  192.168.131.10 -> 192.168.131.1:9090
/husky/diagnostics, /husky/relay_state  ║
                                        ╚═══════> rosbridge_websocket :9090
                                                   ├─ publishes /cmd_vel ──> Husky twist_mux (external, prio 1)
                                                   └─ subscribes /status, /odometry/filtered, /diagnostics

rosbridge_server (ROS 2) :9090 <── dashboard (ws://husky-box.local:9090)
```

## 1. Options compared

| Option | Works with Jazzy? | Custom `husky_msgs/HuskyStatus` | cmd_vel 20 Hz, watchdog | Effort | Maintenance risk |
|---|---|---|---|---|---|
| **A. Relay over the Husky's ROS1 rosbridge** (recommended) | Yes: a native Jazzy `rclpy` node; nothing ROS1 on the mini PC | Husky side: rosbridge already serializes it (dashboard reads it today). ROS 2 side: a copy of the `.msg` in our workspace (`husky_msgs`, same name and fields) | JSON over one TCP socket on a cable: expected a few ms (to measure). Fails safe: if the relay, socket or rosbridge dies, nothing reaches the Husky and its own timeouts stop it | Low-medium: about 200-300 lines of Python + tests, one `.msg` package | Low: our code, apt-only dependencies (`python3-websocket`), rosbridge v2 protocol is stable. Only the topics we list are bridged |
| B. `ros1_bridge` in Docker, **Jazzy** inside (Noetic built from source / Ubuntu universe ROS 1 packages in `ubuntu:noble`) | Yes, same distro as the host, so DDS and type hashes match. Not an official configuration: `ros1_bridge` has no Jazzy release, Noetic is EOL since May 2025; community builders exist ([TommyChangUMD/ros-jazzy-ros1-bridge-builder](https://github.com/TommyChangUMD/ros-jazzy-ros1-bridge-builder), [Lukas-Kozel/ros-noetic-jazzy-bridge](https://github.com/Lukas-Kozel/ros-noetic-jazzy-bridge)) | Must build `husky_msgs` for ROS1 **and** ROS 2 inside the image before the bridge; the bridge maps same-named packages and fields automatically | C++, native transports, sub-ms. But ROS1 networking both ways (XML-RPC + TCPROS on random ports, `ROS_IP` on every Husky boot service); after a Husky `roscore` restart the bridge does not re-register: needs a container restart | Medium-high: 10-60 min image build, ~1 GB RAM per compile job, template-heavy C++ | Medium-high: community Dockerfiles with few users; rebuild when Jazzy updates its message packages |
| C. `ros1_bridge` in Docker with **Humble** or **Foxy** inside (official `ros:foxy-ros1-bridge`-style images, focal/jammy) | Only via cross-distro DDS to the Jazzy host. ROS 2 does not support cross-distro communication; Jazzy has real type hashes (RIHS01), Humble/Foxy do not. Often works for simple types, not guaranteed | Same as B | Same as B, plus a DDS hop of uncertain compatibility | Medium (Foxy: all binaries) | High: unsupported combination, Foxy EOL |
| D. `zenoh-bridge-ros1` + `zenoh-bridge-ros2dds` | Bridge binaries run anywhere | Not converted: the ROS1 plugin carries ROS1-serialized payloads, the ROS 2 plugin CDR, so a translator is still needed (our reading of the projects, not tested) | Good transport | High | High: `zenoh-plugin-ros1` has had no release since 0.11.0-rc.3 (2024) |
| E. ROS 2 on the Husky side (Clearpath's Jazzy stack: Ubuntu 24.04 + `clearpath_robot`, A200 supported on amd64) | Native, no bridge at all | Clearpath ROS 2 messages (`clearpath_platform_msgs/Status`, `Power`), dashboard would change | Native DDS over the cable | High: reinstall the Husky onboard PC, re-do its config | Low afterwards, but it changes a fixed fact (Husky runs Noetic) and risks the robot's working setup. Long-term option only, ask first |
| F. Keep the dashboard on the Husky's rosbridge (today's test path) | n/a | Works | **Unsafe as a final design**: bypasses the mini PC safety chain, link watchdog and STOP latch | None | n/a: test path only |

Why A over B: it needs no ROS1 on the mini PC and no ROS1 networking across the cable (the Husky's
rosbridge talks to its own `roscore` on 127.0.0.1; the only network flow is TCP 9090 from
`192.168.131.10` to `192.168.131.1`). The custom message is free on the ROS1 side. It survives a
Husky `roscore`/rosbridge restart by reconnecting. It bridges only an explicit list, so the
dashboard's zero `/cmd_vel` on ROS 2 can never leak to the Husky's `/cmd_vel` and bypass the safety
chain (a risk with `ros1_bridge dynamic_bridge`; with B use `parameter_bridge` only). And it is
already half-proven: the dashboard reads `/status` and `/odometry/filtered` from that rosbridge today.

Costs of A: JSON encoding on the Husky's Python rosbridge (fine for a few topics at 1-50 Hz, not for
images or point clouds, which stay on the mini PC anyway); we own ~300 lines of code; the Husky
rosbridge becomes a boot-critical service.

### Docker or native

**Decided: native** (confirmed by the user, December 2026; `CLAUDE.md` updated). Docker was only
needed because ROS1 cannot be installed on Ubuntu 24.04. The relay contains no ROS1, so it runs as a
normal package in `ros2_ws` started by systemd, like the other mini PC nodes. This also avoids the
Fast DDS shared-memory pitfalls of a Jazzy container next to native Jazzy nodes (shared `ipc`,
root-owned `/dev/shm` segments blocking the `husky` user). Docker vs native makes no difference for
remote use: the relay only talks to the Husky over the robot's LAN. The fallback B is Docker in any
case.

## 2. Decision and fallback

1. **Build A** (`ros2_ws/src/husky_ros1_relay` + `ros2_ws/src/husky_msgs`).
2. **If A fails on the robot** (latency or jitter on `/cmd_vel` over 50 ms, Husky rosbridge CPU too
   high, unstable connection): **fall back to B**, `ros1_bridge parameter_bridge` in a Jazzy + Noetic
   Docker image, with the same topic list and names (section 3) so nothing else changes. Start from
   one of the community builders above, pin its commit, add `husky_msgs` on both sides.
3. **Long term** (ask first): E, Clearpath's ROS 2 Jazzy stack on the Husky, removes the bridge.

## 3. Topics

Names on ROS 2 keep the names the dashboard already uses (`/status`, `/odometry/filtered`), so the
dashboard works unchanged in both the ROS1 test path and the ROS 2 path. Everything else from the
Husky gets a `/husky/` prefix to avoid clashes with mini PC nodes.

| ROS 2 (mini PC) | Type (ROS 2) | Dir | ROS1 (Husky) | Type (ROS1) | Rate | Notes |
|---|---|---|---|---|---|---|
| `/husky/cmd_vel` | `geometry_msgs/msg/Twist` | 2 → 1 | `/cmd_vel` | `geometry_msgs/Twist` | 20 Hz while driving, silent when idle | Output of `speed_gate` ([teleop.md](teleop.md)). Husky `twist_mux` input `external` (priority 1, timeout 0.5 s); then `husky_velocity_controller` (`cmd_vel_timeout` 0.25 s). Clearpath joystick (priority 10) and `kb_teleop` (9) override us: a local manual override. Values from Clearpath's `husky_control` Noetic config; confirm on the robot |
| `/status` | `husky_msgs/msg/HuskyStatus` | 1 → 2 | `/status` | `husky_msgs/HuskyStatus` | as published (~1 Hz, confirm) | Battery, currents, temperatures, `e_stop`, `lockout`, `timeout`. Source for the future `/safety/lock/estop` publisher |
| `/odometry/filtered` | `nav_msgs/msg/Odometry` | 1 → 2 | `/odometry/filtered` | `nav_msgs/Odometry` | throttle to 10 Hz for the dashboard | Husky's own EKF (wheels + its IMU if fitted). When our `robot_localization` arrives, name its outputs `/odometry/local` and `/odometry/global` (dual-EKF GPS convention) so they do not clash; update `rosTopics.ts` then |
| `/husky/diagnostics` | `diagnostic_msgs/msg/DiagnosticArray` | 1 → 2 | `/diagnostics` | `diagnostic_msgs/DiagnosticArray` | 1 Hz | Optional, for debugging (Foxglove). Renamed to avoid the mini PC's own `/diagnostics` |
| `/husky/wheel_odom` | `nav_msgs/msg/Odometry` | 1 → 2 | `/husky_velocity_controller/odom` | `nav_msgs/Odometry` | full rate (50 Hz?) | **Later**, input for `robot_localization` (roadmap step 5). Plus `/imu/data` if the Husky has an IMU (open question) |

Never bridged: ROS 2 `/cmd_vel` (the dashboard's harmless zero on STOP) and ROS1 `/cmd_vel` back to
ROS 2 (loops). Optional, not in the first version: also publish `true` on the Husky's `twist_mux`
lock `/e_stop` (`std_msgs/Bool`, priority 255) while our STOP is latched, as a second, Husky-side stop
layer. Decide after the basic chain works (nothing else on the Husky may use `/e_stop`; check
`rostopic info /e_stop`).

### Relay behaviour (`husky_ros1_relay`, as built)

Package `ros2_ws/src/husky_ros1_relay` (ament_python, node `husky_ros1_relay`, executable `relay`,
launch `relay.launch.py`). The logic is in ROS-free modules tested with plain pytest:
`convert.py` (JSON <-> field dicts), `timing.py` (stale-command buffer, backoff), `topics.py` (topic
table rules), `client.py` (WebSocket threads); `relay_node.py` is the thin rclpy wrapper.

- rosbridge v2 protocol over `python3-websocket` (websocket-client 1.7.0 on Ubuntu 24.04, apt,
  rosdep key `python3-websocket`); no `roslibpy` (pip only, blocked system-wide on Ubuntu 24.04).
- Topic table in `config/topics.yaml` (the table above; checked at start-up: only one Twist goes to
  the Husky, ROS 2 `/cmd_vel` is refused, no ROS1 topic both sent and received). Parameters in
  `config/relay.yaml`: `url` (`ws://192.168.131.1:9090`), timeouts, limits.
- Reconnect with backoff 1, 2, 4, 5, 5 ... s (`reconnect_initial_s`, `reconnect_max_s`), reset once
  connected. (The design said "every 1 s"; backoff avoids a tight loop when the Husky is off.)
- Link liveness: a WebSocket ping every `ping_interval_s` (0.25 s; rosbridge's tornado answers with a
  pong). Nothing received (data or pong) for `stall_timeout_s` (1.0 s) → link down. A dead link is
  closed with a TCP reset (`SO_LINGER` 0), so commands still queued in the kernel are thrown away
  instead of being delivered late when a cable comes back. Then reconnect.
- ROS1 → ROS 2: `subscribe` with `throttle_rate` and `queue_length: 1`; the JSON dict is converted
  with `rosidl_runtime_py.set_message_fields` after renaming time fields (`secs`/`nsecs` →
  `sec`/`nanosec`), dropping `header.seq`, `null` → NaN, and `DiagnosticStatus.level` int → byte.
  Stamps are kept, so the clocks must be synchronised (below). A message that does not fit the
  ROS 2 type (for example a field missing from our `HuskyStatus.msg`) is logged every 30 s and
  skipped; the link stays up.
- ROS 2 → ROS1 (`/husky/cmd_vel` → `/cmd_vel`): `advertise` once per connection, then `publish`
  each message **once**. Never re-sent or held. Latest-only send buffer: a command older than
  `cmd_max_age_s` (0.2 s) when it could be sent is dropped; a command is also dropped when the
  link is down or has been silent for `stall_timeout_s`. The buffer is cleared on disconnect and on
  connect, so nothing old is replayed after a reconnect. Non-finite values become 0; a last-resort
  clamp `max_linear` 1.0 m/s / `max_angular` 1.5 rad/s (hard caps 1.0 / 2.0 in code; the real limits
  are in `husky_teleop_safety`). On a clean stop (Ctrl+C, `systemctl stop`) one zero twist is sent
  as the last command (`send_zero_on_shutdown`).
- Publishes `/husky/relay_state` (`std_msgs/msg/String`, JSON, 1 Hz and on every link change; in
  `dashboard/src/data/rosTopics.ts` as `relayState`, not shown in the UI yet):

  ```json
  {"connected":true,"url":"ws://192.168.131.1:9090","connected_for_s":14.0,"rx_age_s":0.08,
   "msg_age_s":{"/status":0.96,"/odometry/filtered":0.08,"/husky/diagnostics":0.96},
   "connections":1,"last_error":"","cmd_sent":120,"cmd_dropped_stale":0,
   "cmd_dropped_replaced":0,"cmd_dropped_no_link":0,"stamp":1765800000.123}
  ```

  `msg_age_s` values are `null` until the first message; `rx_age_s` is `null` while disconnected.
  The task asked for a `std_msgs/Bool` link topic as an alternative; the design's JSON topic was kept
  (it carries `connected` plus the reason and ages). A future `/safety/lock/estop` publisher or a
  dashboard "Husky link" badge reads it.
- `ros2_ws/src/husky_msgs`: ROS 2 copy of `husky_msgs/HuskyStatus.msg` from the `noetic-devel`
  branch (husky_msgs 0.6.10), same field names, types and order; only `Header` → `std_msgs/Header`.
- Tests: `colcon test --packages-select husky_ros1_relay` (56 tests: conversions, stale-command and
  backoff rules, topic table rules, the client threads against a fake connection, flake8, pep257).
  Without ROS: `cd ros2_ws/src/husky_ros1_relay && python3 -m pytest test/test_convert.py
  test/test_timing.py test/test_topics.py test/test_client.py`.

### Failure behaviour (expected, to confirm on the robot)

| Failure | What stops the Husky | Expected worst case |
|---|---|---|
| Relay crashes, LAN cable pulled, Husky rosbridge dies | No more `/cmd_vel` → Husky controller `cmd_vel_timeout` | ~0.25-0.5 s |
| Husky `roscore` restarts | Same; relay reconnects when rosbridge is back, sends nothing old | ~0.25-0.5 s |
| Mini PC safety chain locks (STOP, link watchdog) | `speed_gate` outputs zeros, then silence | one 20 Hz period |
| Someone uses the Clearpath joystick | Husky `twist_mux` gives it priority | immediate |

## 4. Networking

Relay (A):

| Machine | Setting |
|---|---|
| Husky | Confirmed on the robot: the base, `roscore` and the VLP-16 start from `ros.service` (robot_upstart; `/usr/sbin/ros-start` launches every file in `/etc/ros/noetic/ros.d/`). `husky_core.service` is a duplicate bringup that fails at boot (port 11311 already in use) and can be ignored. `ros-start` hard-codes `ROS_HOSTNAME=$(hostname)` (`cpr-a200-1068`), which wins over `ROS_IP` in ROS1, so the Husky's boot nodes advertise that name: the relay does not care (it only talks to rosbridge locally on the Husky), and the mini PC resolves it through `/etc/hosts` (`192.168.131.1 cpr-a200-1068`) for any direct ROS1 use (the `ros1_bridge` fallback). Rosbridge starts at boot from `/etc/ros/noetic/ros.d/rosbridge.launch` (includes `rosbridge_server rosbridge_websocket.launch`). `192.168.131.1` sits on bridge `br0` (Husky ports `eno1`, `enp1s0`); the VLP-16 is `192.168.131.20` on the same subnet. Optional hardening: `address:=192.168.131.1` so 9090 is not open on the Husky's Wi-Fi (the laptop SSH tunnel then forwards to `192.168.131.1:9090` instead of `127.0.0.1:9090`) |
| Husky firewall | TCP 9090 open from `192.168.131.0/24` (check `sudo ufw status`; Clearpath images normally have no firewall) |
| Mini PC | Nothing ROS1. ROS 2 as today (`ROS_DOMAIN_ID=42`). Rosbridge (ROS 2) on TCP 9090 for the dashboard |
| Both | **Clock sync**: mini PC as `chrony` server for `192.168.131.0/24` (it has internet over Wi-Fi), Husky as `chrony` client. Needed for message stamps (`robot_localization`, Nav2). Check with `chronyc tracking` on the Husky |

`ros1_bridge` fallback (B) additionally needs: in the container `ROS_MASTER_URI=http://192.168.131.1:11311`,
`ROS_IP=192.168.131.10`, `network_mode: host`; the Husky's boot nodes advertise `cpr-a200-1068` (hard-coded `ROS_HOSTNAME` in `/usr/sbin/ros-start`), so the mini PC's `/etc/hosts` (and the container's, via host networking) must map it to `192.168.131.1`
(otherwise it advertises `cpr-a200-1068`, which the mini PC cannot resolve; add
`192.168.131.1 cpr-a200-1068` to the mini PC's `/etc/hosts` as a second line of defence); TCP 11311
plus all ephemeral ports (XML-RPC and TCPROS, both directions) open on the `192.168.131.0/24` link.

## 5. Start at boot (mini PC)

`minipc/setup_ros_services.sh` (idempotent, `set -euo pipefail`, run with `sudo bash` after building
the workspace as `husky`) installs these systemd units, running as user `husky`. Default: the relay
only (`sudo bash minipc/setup_ros_services.sh`); others by name
(`sudo bash minipc/setup_ros_services.sh relay rosbridge teleop-safety`); `--remove <name>` undoes it.
It installs the apt package each unit needs (`python3-websocket`, `ros-jazzy-rosbridge-suite`,
`ros-jazzy-twist-mux`), refuses to install a unit whose workspace package is not built, then
enables and (re)starts the units. Logs: `journalctl -u husky-ros1-relay -f`.

| Unit | Runs | Restart |
|---|---|---|
| `husky-ros1-relay.service` | `ros2 launch husky_ros1_relay relay.launch.py` | `Restart=always`, `RestartSec=2` |
| `husky-rosbridge.service` | `ros2 launch rosbridge_server rosbridge_websocket_launch.xml` (`ros-jazzy-rosbridge-suite`) | same |
| `husky-teleop-safety.service` | `ros2 launch husky_teleop_safety teleop_safety.launch.py` | same |

Each unit: `After=network-online.target`, `Environment=ROS_DOMAIN_ID=42`, `User=husky`,
`ExecStart=/bin/bash -c 'source /opt/ros/jazzy/setup.bash && source /home/husky/projectjob/ros2_ws/install/setup.bash && exec ros2 launch ...'`
(other path: `HUSKY_WS=/path/to/ros2_ws`), `StartLimitIntervalSec=0` so it keeps restarting.
Rosbridge must source the workspace so it knows `husky_msgs`. Only the relay unit has been run (as
its `ExecStart` line, in a container); the rosbridge and teleop-safety units are untested. These may later
merge into one bringup launch. Fallback B: `docker compose` file in `minipc/ros1_bridge/` with
`restart: unless-stopped`, image pinned by tag and digest.

## 6. Test plan on the robot

**Safety:** all four wheels off the ground (Husky on blocks), physical e-stop in hand, area clear.
Do not test on the ground until every step passes. Nothing else may publish `/husky/cmd_vel` during
steps 1-7 (do not start `husky_teleop_safety` yet). Mini PC terminals (`ssh husky@husky-box.local`):
`source /opt/ros/jazzy/setup.bash && source ~/projectjob/ros2_ws/install/setup.bash`
(`ROS_DOMAIN_ID=42` comes from `.bashrc`).

1. **Husky facts** (`ssh husky-a200`):
   - `env | grep ROS_` → `ROS_MASTER_URI=http://127.0.0.1:11311`, `ROS_IP=192.168.131.1`.
   - `rostopic info /cmd_vel` → subscriber `/twist_mux` (if it is `husky_velocity_controller`
     directly, stop and re-check the design).
   - `rosparam get /twist_mux/topics` and `rosparam get /twist_mux/locks` → `cmd_vel` priority 1,
     timeout 0.5; lock `e_stop`. `rosparam get /husky_velocity_controller/cmd_vel_timeout` → 0.25.
   - `rosmsg show husky_msgs/HuskyStatus` → compare with `ros2_ws/src/husky_msgs/msg/HuskyStatus.msg`
     field by field (names, types, order).
   - `rostopic hz /status /odometry/filtered /husky_velocity_controller/odom` → note the rates.
   - `rosnode list | grep rosbridge` and `sudo ss -ltnp | grep 9090` → rosbridge listening.
   - `date -u` on both machines → within a second (else set up `chrony` first).
2. **Reach rosbridge from the mini PC**: `nc -zv 192.168.131.1 9090` → `succeeded`. Then
   (`sudo apt install python3-websocket` once):

   ```bash
   python3 - <<'PY'
   import json, websocket
   ws = websocket.create_connection('ws://192.168.131.1:9090', timeout=5)
   ws.send(json.dumps({'op': 'subscribe', 'topic': '/status', 'type': 'husky_msgs/HuskyStatus'}))
   print(json.loads(ws.recv())['msg']['battery_voltage'])
   PY
   ```

   → the battery voltage (about 24-29 V).
3. **Build** (on the mini PC, as `husky`; `git pull` first):

   ```bash
   sudo apt install -y python3-websocket python3-yaml
   cd ~/projectjob/ros2_ws
   source /opt/ros/jazzy/setup.bash
   colcon build --packages-select husky_msgs husky_ros1_relay
   colcon test --packages-select husky_ros1_relay && colcon test-result --verbose
   source install/setup.bash
   ros2 interface show husky_msgs/msg/HuskyStatus
   ```

   → build finishes, `56 tests, 0 errors, 0 failures`, and the interface lists the fields from
   step 1. (`rosdep install --from-paths src -y --ignore-src` installs the same apt packages.)
4. **Run by hand, read path**: `ros2 launch husky_ros1_relay relay.launch.py` → log line
   `rosbridge link UP: ws://192.168.131.1:9090 (3 topics from the Husky, cmd -> /cmd_vel)`.
   In a second terminal:
   - `ros2 topic echo --once /status` → `battery_voltage` as in step 2; `e_stop` matches the
     physical button (press it: `true`, release: `false`).
   - `ros2 topic hz /odometry/filtered` → about 10 Hz.
   - `ros2 topic echo --once /husky/diagnostics` → Husky diagnostics (optional topic).
   - `ros2 topic echo /husky/relay_state --field data` → `{"connected":true,...}`, `msg_age_s` of
     `/status` below about 1.5 s.
   - Spin a wheel by hand: `/odometry/filtered` twist changes.
5. **Dashboard over ROS 2** (optional now): `sudo apt install ros-jazzy-rosbridge-suite`, then
   `ros2 launch rosbridge_server rosbridge_websocket_launch.xml` on the mini PC; on the laptop
   `VITE_SOURCE=ros VITE_ROS_VERSION=2 VITE_ROSBRIDGE_URL=ws://husky-box.local:9090`
   and `npm run dev` (no tunnel) → `Source: ROS ws://husky-box.local:9090`, battery shown, speed 0.00.
6. **Write path, without the safety chain, wheels up**: on the Husky `rostopic hz /cmd_vel` and
   `rostopic echo /husky_velocity_controller/cmd_vel`. On the mini PC:
   `ros2 topic pub -r 20 /husky/cmd_vel geometry_msgs/msg/Twist "{linear: {x: 0.1}}"` → Husky shows
   ~20 Hz, `linear.x: 0.1`, wheels turn slowly forward. Ctrl+C → wheels stop within ~0.5 s and
   `/cmd_vel` goes silent. Also: ROS 2 `ros2 topic pub -r 20 /cmd_vel geometry_msgs/msg/Twist "{linear: {x: 0.1}}"`
   → **nothing** on the Husky's `/cmd_vel`. And a clamp check:
   `ros2 topic pub -r 20 /husky/cmd_vel geometry_msgs/msg/Twist "{linear: {x: 0.0}, angular: {z: 9.0}}"`
   for one second → Husky `/cmd_vel` shows `angular.z: 1.5` (keep it short: the wheels spin fast).
7. **Failure tests, wheels up**, each while step 6's first publisher (`linear.x: 0.1`) runs:
   - Ctrl+C the relay → wheels stop at once (a zero twist is sent on a clean stop); start it again
     → wheels turn again only because the publisher still runs (with the safety chain, step 8
     covers re-arm). `pkill -9 -f husky_ros1_relay/relay` (crash, no zero) → wheels stop within ~0.5 s
     (Husky timeout).
   - Unplug the LAN cable → wheels stop within ~0.5 s; relay logs `rosbridge link DOWN (no data or
     pong for 1.0x s (link stalled))`; `/husky/relay_state` shows `"connected":false`. Plug back →
     `link UP` within a few seconds, and **no burst** of old commands (on the Husky,
     `rostopic echo /cmd_vel` shows only new messages).
   - On the Husky, kill rosbridge (`rosnode kill /rosbridge_websocket`) → wheels stop; relay logs
     `link DOWN` and retries every 1-5 s; reconnects when rosbridge is back
     (`sudo systemctl restart ros`, base stops for ~30 s).
   - Hold the Clearpath joystick deadman and drive → the joystick wins.
   Record the stop times.
8. **Full chain**: start the teleop safety chain (`ros2 launch husky_teleop_safety teleop_safety.launch.py`)
   with the relay and rosbridge, then run the procedure in [teleop.md](teleop.md#test-procedure-on-the-robot),
   steps 1-12.
9. **Load**: `top` on the Husky during step 8 → rosbridge CPU (note it); `ros2 topic hz /husky/cmd_vel`
   vs `rostopic hz /cmd_vel` → same rate, jitter under ~10 ms.
10. **Boot**: stop the hand-started relay, then `cd ~/projectjob && sudo bash minipc/setup_ros_services.sh`
    → `husky-ros1-relay.service: enabled and running`; `journalctl -u husky-ros1-relay -f` shows
    `link UP`. Power-cycle both machines; without any SSH session `ros2 topic echo --once /status`
    on the mini PC works. When rosbridge (ROS 2) also runs as a service
    (`sudo bash minipc/setup_ros_services.sh relay rosbridge`), the dashboard connects to
    `ws://husky-box.local:9090` and shows the battery. Undo: `sudo bash minipc/setup_ros_services.sh --remove relay`.

## 7. Unsure / to verify on the hardware

- The Husky's `twist_mux` inputs, priorities and the controller timeout are taken from Clearpath's
  public `husky_control` Noetic config; this robot's config may differ (step 1).
- `HuskyStatus` fields copied from the public Noetic `husky_msgs`; confirm with `rosmsg show`.
- `/status` and odometry rates, and whether an IMU is fitted (`/imu/data`).
- Rosbridge from `/etc/ros/noetic/ros.d/rosbridge.launch`: comes up after `sudo systemctl restart ros` and after a full Husky reboot (both tested).
- Latency and jitter of the rosbridge path, and the Husky rosbridge's CPU load, are estimates until
  step 9 is measured.
- Whether anything on the Husky already publishes `/e_stop`.
- The fallback B images (community builders) have not been built or reviewed here.
- Relay: the stall timeout (1 s) and command age (0.2 s) are untested choices. Within the stall
  window a few commands can still sit in the kernel's send queue; check in step 7 (cable pull) that
  no burst arrives after replugging.
- Relay: rosbridge on the Husky (Noetic `rosbridge_server`, tornado) is expected to answer WebSocket
  pings; if `/husky/relay_state` flaps between connected and not while topics flow, check this first.
- Relay: rosbridge's JSON for `NaN`/`inf` (e.g. odometry covariance) is handled as `NaN` or `null`;
  not seen on the real robot yet.

## Sources (checked December 2026)

- [ros2/ros1_bridge](https://github.com/ros2/ros1_bridge): no Jazzy release; Ubuntu 24.04 has no ROS 1 binaries; Noetic EOL May 2025.
- [Using ros1_bridge with upstream ROS on Ubuntu 22.04](https://docs.ros.org/en/jazzy/How-To-Guides/Using-ros1_bridge-Jammy-upstream.html).
- [REP 2016 (type hashes)](https://github.com/ros-infrastructure/rep/blob/master/rep-2016.rst); cross-distro DDS is not supported.
- [eclipse-zenoh/zenoh-plugin-ros1](https://github.com/eclipse-zenoh/zenoh-plugin-ros1).
- [Clearpath supported components (ROS 2 Jazzy, A200)](https://docs.clearpathrobotics.com/docs/ros/supported-components).
- Clearpath `husky` Noetic sources: [`husky_control/config/twist_mux.yaml`](https://github.com/husky/husky/blob/noetic-devel/husky_control/config/twist_mux.yaml), `control.yaml` (`cmd_vel_timeout: 0.25`), [`husky_msgs/msg/HuskyStatus.msg`](https://github.com/husky/husky/blob/noetic-devel/husky_msgs/msg/HuskyStatus.msg).
- rosdep keys: `python3-websocket` (apt); `roslibpy-pip` is pip only.
