# ROS1 (Husky) <-> ROS 2 (mini PC) bridge

How the mini PC (ROS 2 Jazzy) reads the Husky's base topics and drives it, given that the Husky
onboard PC runs ROS1 Noetic. Status: **design only, not built or tested** (December 2026). Part of
[architecture.md](architecture.md); the velocity chain that feeds it is in [teleop.md](teleop.md).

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

`CLAUDE.md` says the bridge runs in **Docker**. Docker was needed because ROS1 cannot be installed on
Ubuntu 24.04. The relay contains no ROS1, so the recommendation is to run it **natively** as a normal
package in `ros2_ws` started by systemd, like the other mini PC nodes. Running a Jazzy container next
to native Jazzy nodes adds Fast DDS shared-memory pitfalls (container and host must share `ipc`, and
`/dev/shm` segments created by root in the container can block the `husky` user). **This changes a
fixed fact and needs your OK.** If you prefer to keep Docker, the relay runs unchanged in a pinned
`ros:jazzy-ros-base` image with `network_mode: host`, `ipc: host` and
`FASTDDS_BUILTIN_TRANSPORTS=UDPv4` (to verify). The fallback B is Docker in any case.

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

### Relay behaviour (design for `husky_ros1_relay`)

- rosbridge v2 protocol over `python3-websocket` (apt, rosdep key `python3-websocket`); no `roslibpy`
  (pip only, blocked system-wide on Ubuntu 24.04).
- Topic table in `config/topics.yaml`; URL `ws://192.168.131.1:9090`, reconnect every 1 s.
- ROS1 → ROS 2: `subscribe` with `throttle_rate` and `queue_length: 1`; convert the JSON dict to the
  ROS 2 message with `rosidl_runtime_py.set_message_fields` after renaming time fields
  (`secs`/`nsecs` → `sec`/`nanosec`) and dropping `header.seq`. Stamps are kept, so the clocks must be
  synchronised (below).
- ROS 2 → ROS1 (`/husky/cmd_vel`): `advertise` once per connection, then `publish` each message
  **once**. Never re-send or hold the last command. Latest-only send buffer: a command older than
  `cmd_max_age_s` (0.2 s) when the socket is ready is dropped, so a stalled TCP link cannot release a
  burst of stale commands. On disconnect the buffer is cleared.
- Publishes `/husky/relay_state` (`std_msgs/msg/String` JSON, 1 Hz: `connected`, age of the last
  `/status`) so the dashboard can show "Husky link". Add to `rosTopics.ts` when built.
- Unit tests (pytest) for the dict conversion and the stale-command rule.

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

When the relay is built, add `minipc/setup_ros_services.sh` (idempotent, `set -euo pipefail`, run with
`sudo bash`) that installs systemd units running as user `husky`:

| Unit | Runs | Restart |
|---|---|---|
| `husky-ros1-relay.service` | `ros2 launch husky_ros1_relay relay.launch.py` | `Restart=always`, `RestartSec=2` |
| `husky-rosbridge.service` | `ros2 launch rosbridge_server rosbridge_websocket_launch.xml` (`ros-jazzy-rosbridge-suite`) | same |
| `husky-teleop-safety.service` | `ros2 launch husky_teleop_safety teleop_safety.launch.py` | same |

Each unit: `After=network-online.target`, `Environment=ROS_DOMAIN_ID=42`,
`ExecStart=/bin/bash -c 'source /opt/ros/jazzy/setup.bash && source /home/husky/projectjob/ros2_ws/install/setup.bash && exec ros2 launch ...'`
(adjust the repo path). Rosbridge must source the workspace so it knows `husky_msgs`. These may later
merge into one bringup launch. Fallback B: `docker compose` file in `minipc/ros1_bridge/` with
`restart: unless-stopped`, image pinned by tag and digest.

## 6. Test plan on the robot

**Safety:** all four wheels off the ground (Husky on blocks), physical e-stop in hand, area clear.
Do not test on the ground until every step passes. Mini PC terminals:
`source /opt/ros/jazzy/setup.bash && source ~/projectjob/ros2_ws/install/setup.bash`.

1. **Husky facts** (`ssh husky-a200`):
   - `env | grep ROS_` → `ROS_MASTER_URI=http://127.0.0.1:11311`, `ROS_IP=192.168.131.1`.
   - `rostopic info /cmd_vel` → subscriber `/twist_mux` (if it is `husky_velocity_controller`
     directly, stop and re-check the design).
   - `rosparam get /twist_mux/topics` and `rosparam get /twist_mux/locks` → `cmd_vel` priority 1,
     timeout 0.5; lock `e_stop`. `rosparam get /husky_velocity_controller/cmd_vel_timeout` → 0.25.
   - `rosmsg show husky_msgs/HuskyStatus` → compare with `ros2_ws/src/husky_msgs/msg/HuskyStatus.msg`
     field by field.
   - `rostopic hz /status /odometry/filtered /husky_velocity_controller/odom` → note the rates.
   - `rosnode list | grep rosbridge` and `sudo ss -ltnp | grep 9090` → rosbridge listening.
   - `date -u` on both machines → within a second (else set up `chrony` first).
2. **Reach rosbridge from the mini PC**: `nc -zv 192.168.131.1 9090` → `succeeded`. Then
   (`sudo apt install python3-websocket` once):

   ```bash
   python3 - <<'EOF'
   import json, websocket
   ws = websocket.create_connection('ws://192.168.131.1:9090', timeout=5)
   ws.send(json.dumps({'op': 'subscribe', 'topic': '/status', 'type': 'husky_msgs/HuskyStatus'}))
   print(json.loads(ws.recv())['msg']['battery_voltage'])
   EOF
   ```

   → the battery voltage (about 24-29 V).
3. **Build**: `cd ~/projectjob/ros2_ws && rosdep install --from-paths src -y --ignore-src && colcon build && colcon test && colcon test-result --verbose`;
   `ros2 interface show husky_msgs/msg/HuskyStatus` → the fields from step 1.
4. **Read path**: start the relay (`ros2 launch husky_ros1_relay relay.launch.py`). In another
   terminal: `ros2 topic echo --once /status` → battery voltage as in step 2, `e_stop` matches the
   physical button (press it: `true`); `ros2 topic hz /odometry/filtered` → ~10 Hz;
   `ros2 topic echo /husky/relay_state` → `"connected": true`. Push the Husky by hand on blocks
   (spin a wheel): `/odometry/filtered` twist changes.
5. **Dashboard over ROS 2**: `ros2 launch rosbridge_server rosbridge_websocket_launch.xml` on the mini
   PC; on the laptop `VITE_SOURCE=ros VITE_ROS_VERSION=2 VITE_ROSBRIDGE_URL=ws://husky-box.local:9090`
   and `npm run dev` (no tunnel) → `Source: ROS ws://husky-box.local:9090`, battery shown, speed 0.00.
6. **Write path, without the safety chain, wheels up**: on the Husky `rostopic hz /cmd_vel` and
   `rostopic echo /husky_velocity_controller/cmd_vel`. On the mini PC:
   `ros2 topic pub -r 20 /husky/cmd_vel geometry_msgs/msg/Twist "{linear: {x: 0.1}}"` → Husky shows
   ~20 Hz, `linear.x: 0.1`, wheels turn slowly forward. Ctrl+C → wheels stop within ~0.5 s and
   `/cmd_vel` goes silent. Also: ROS 2 `ros2 topic pub -r 20 /cmd_vel geometry_msgs/msg/Twist "{linear: {x: 0.1}}"`
   → **nothing** on the Husky's `/cmd_vel`.
7. **Failure tests, wheels up**, each while step 6's publisher runs:
   - `pkill -f ros1_relay` → wheels stop within ~0.5 s; restart the relay → they turn again only
     because the publisher still runs (with the safety chain, step 8 covers re-arm).
   - Unplug the LAN cable → wheels stop; relay logs disconnect; plug back → relay reconnects.
   - On the Husky, kill rosbridge (`rosnode kill /rosbridge_websocket`) → wheels stop; relay
     reconnects when rosbridge is restarted.
   - Hold the Clearpath joystick deadman and drive → the joystick wins.
   Record the stop times.
8. **Full chain**: start the teleop safety chain (`ros2 launch husky_teleop_safety teleop_safety.launch.py`)
   with the relay and rosbridge, then run the procedure in [teleop.md](teleop.md#test-procedure-on-the-robot),
   steps 1-12.
9. **Load**: `top` on the Husky during step 8 → rosbridge CPU (note it); `ros2 topic hz /husky/cmd_vel`
   vs `rostopic hz /cmd_vel` → same rate, jitter under ~10 ms.
10. **Boot**: enable the services (section 5) and the Husky rosbridge at boot, power-cycle both, then
    without any SSH: the dashboard connects to `ws://husky-box.local:9090` and shows the battery.

## 7. Unsure / to verify on the hardware

- The Husky's `twist_mux` inputs, priorities and the controller timeout are taken from Clearpath's
  public `husky_control` Noetic config; this robot's config may differ (step 1).
- `HuskyStatus` fields copied from the public Noetic `husky_msgs`; confirm with `rosmsg show`.
- `/status` and odometry rates, and whether an IMU is fitted (`/imu/data`).
- Rosbridge from `/etc/ros/noetic/ros.d/rosbridge.launch`: comes up after `sudo systemctl restart ros` (tested); after a full Husky reboot (to confirm).
- Latency and jitter of the rosbridge path, and the Husky rosbridge's CPU load, are estimates until
  step 9 is measured.
- Whether anything on the Husky already publishes `/e_stop`.
- The fallback B images (community builders) have not been built or reviewed here.
- Native vs Docker for the relay: needs your decision (section 1).

## Sources (checked December 2026)

- [ros2/ros1_bridge](https://github.com/ros2/ros1_bridge): no Jazzy release; Ubuntu 24.04 has no ROS 1 binaries; Noetic EOL May 2025.
- [Using ros1_bridge with upstream ROS on Ubuntu 22.04](https://docs.ros.org/en/jazzy/How-To-Guides/Using-ros1_bridge-Jammy-upstream.html).
- [REP 2016 (type hashes)](https://github.com/ros-infrastructure/rep/blob/master/rep-2016.rst); cross-distro DDS is not supported.
- [eclipse-zenoh/zenoh-plugin-ros1](https://github.com/eclipse-zenoh/zenoh-plugin-ros1).
- [Clearpath supported components (ROS 2 Jazzy, A200)](https://docs.clearpathrobotics.com/docs/ros/supported-components).
- Clearpath `husky` Noetic sources: [`husky_control/config/twist_mux.yaml`](https://github.com/husky/husky/blob/noetic-devel/husky_control/config/twist_mux.yaml), `control.yaml` (`cmd_vel_timeout: 0.25`), [`husky_msgs/msg/HuskyStatus.msg`](https://github.com/husky/husky/blob/noetic-devel/husky_msgs/msg/HuskyStatus.msg).
- rosdep keys: `python3-websocket` (apt); `roslibpy-pip` is pip only.
