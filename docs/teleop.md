# Keyboard teleop (Manual mode)

The dashboard has a mode switch **Auto | Manual**. In Auto the robot follows its mission
(Nav2 GPS waypoints). In Manual the operator drives with the keyboard. The link is 4G with
0.1-0.5 s latency, so every limit is enforced **on the robot**: the dashboard limits speed
too, but the robot never trusts it.

Robot side: ROS 2 package [`ros2_ws/src/husky_teleop_safety`](../ros2_ws/src/husky_teleop_safety)
(nodes `teleop_limiter`, `link_watchdog`, `speed_gate`, plus the `twist_mux` config and a
launch file). Part of the system in [architecture.md](architecture.md); the AI gate is described
in [ai-decision.md](ai-decision.md).

## Interface contract (dashboard <-> robot)

All topics go through rosbridge (WebSocket, port 9090). Message types in ROS 2 form.

| Topic | Type | Direction | Rule |
|---|---|---|---|
| `/dashboard/teleop/cmd_vel` | `geometry_msgs/msg/Twist` | dashboard → robot | Only `linear.x` (m/s, + forward) and `angular.z` (rad/s, + = turn left) are used. Sent at **20 Hz only while a drive key is held**, then **3 zero messages** on release, **nothing** when idle. Only sent in Manual mode. |
| `/dashboard/mode` | `std_msgs/msg/String` | dashboard → robot | `auto` or `manual` (lower case). Sent on change **and re-sent every 1 s**. |
| `/dashboard/stop` | `std_msgs/msg/Empty` | dashboard → robot | STOP button or Space. Latches the stop lock (below). The dashboard keeps also publishing zero `/cmd_vel` as today (harmless, see note). |
| `/dashboard/resume` | `std_msgs/msg/Empty` | dashboard → robot | **New.** Clears the STOP latch (a "Resume" / "Clear stop" button). |
| `/dashboard/heartbeat` | `std_msgs/msg/Empty` | dashboard → robot | Existing, 2 Hz. Missing for 1.5 s → link lock. |
| `/dashboard/mission_cmd` | `std_msgs/msg/String` (JSON) | dashboard → robot | Existing. `{"cmd":"start"}` and `{"cmd":"resume"}` also clear the STOP latch. |
| `/teleop/state` | `std_msgs/msg/String` (JSON) | robot → dashboard | 5 Hz, always (also in Auto). What the robot actually accepts, see below. |

`/teleop/state` JSON:

```json
{"mode": "manual", "active": true, "limited_by": "speed_limit",
 "max_linear": 0.5, "max_angular": 1.0, "lock": "none",
 "linear": 0.42, "angular": 0.0}
```

| Field | Values |
|---|---|
| `mode` | `auto`, `manual`, or `unknown` (no `/dashboard/mode` for 3 s, or none yet). Teleop works only when `manual`. |
| `active` | `true` while the robot is executing teleop commands (manual, no lock, not waiting for re-arm, fresh command or still ramping down). |
| `limited_by` | Why the output differs from what the dashboard asked: `none`, `speed_limit` (clamped to max), `accel` (ramping), `timeout` (commands stopped, ramping to 0), `mode` (not in manual), `lock` (a lock is engaged), `rearm` (release all keys first, see below). |
| `max_linear`, `max_angular` | Limits in force on the robot (m/s, rad/s). The UI should scale its speeds to these. |
| `lock` | Highest engaged lock: `none`, `stop` (STOP latched), `link` (heartbeat lost), `estop` (Husky e-stop, future). |
| `linear`, `angular` | Current teleop output after limits and ramps (before twist_mux and the AI gate). |

Why `/dashboard/resume` was added to the contract: a latched STOP needs an explicit way to clear
it that is not a side effect of normal traffic. The repeated mode message (every 1 s) must not
clear it; only a real mode change, a mission start/resume or `/dashboard/resume` does.

Note on `/cmd_vel`: the robot's velocity chain no longer listens to `/cmd_vel`; the topic that
reaches the Husky is produced only by the speed gate. The zero `/cmd_vel` the dashboard sends on
STOP is therefore harmless but no longer the stop mechanism; `/dashboard/stop` is. (Nav2's own
output must be remapped to `/nav/cmd_vel` for the same reason.)

## Data flow

```
Dashboard (browser, keyboard)
  │ rosbridge WebSocket over Tailscale / 4G
  ▼
/dashboard/teleop/cmd_vel ──> [teleop_limiter] ──> /teleop/cmd_vel_safe ─┐  (priority 100, timeout 0.5 s)
   mode gate, clamp, accel/decel ramps,                                   │
   0.5 s command timeout, re-arm                                          ▼
                                                                    [twist_mux] ──> /cmd_vel_mux
Nav2 (velocity smoother) ──> /nav/cmd_vel ───────────────────────────────┘  (priority 10, timeout 0.5 s)
                                                                          ▲ locks
/dashboard/stop, /dashboard/resume, /dashboard/heartbeat,                 │
/dashboard/mode, /dashboard/mission_cmd ──> [link_watchdog] ──────────────┘
                                             /safety/lock/stop    (255)
                                             /safety/lock/link    (254)
                                             /safety/lock/estop   (253, future)
                                             /safety/lock/manual  (50: blocks Nav2 in Manual)

/cmd_vel_mux ──> [speed_gate] x /ai/speed_scale ──> /husky/cmd_vel ──> ROS1 relay  ──> Husky base
                  stop/link lock -> 0 at once        (TODO: confirm)     (native)       (ROS1 Noetic)
```

The AI gate sits **after** `twist_mux`, so an AI person-stop also stops manual driving. The
locks act in `twist_mux` and again in the gate, so a STOP never depends on AI and never waits
for a timeout.

### twist_mux priorities and timeouts

| Name | Topic | Kind | Priority | Timeout | Notes |
|---|---|---|---|---|---|
| dashboard_stop | `/safety/lock/stop` | lock | 255 | 1.0 s | Published at 10 Hz by `link_watchdog`; if it stops arriving the lock engages (watchdog crash = stop). |
| link_watchdog | `/safety/lock/link` | lock | 254 | 1.0 s | Same keep-alive behaviour. |
| estop | `/safety/lock/estop` | lock | 253 | 0 (never expires) | TODO: publish from the Husky `/status` e-stop flag once the bridge runs. No publisher yet. |
| teleop | `/teleop/cmd_vel_safe` | input | 100 | 0.5 s | |
| manual_mode | `/safety/lock/manual` | lock | 50 | 0 | Engaged while the last mode was `manual`: Nav2 can never drive in Manual, even before the mission node exists. |
| navigation | `/nav/cmd_vel` | input | 10 | 0.5 s | Nav2 output. |

Output `cmd_vel_out` is remapped to `/cmd_vel_mux`.

**TODO(robot): Husky input topic.** The gate publishes on `/husky/cmd_vel` (parameter
`speed_gate.output_topic`). The relay (`husky_ros1_relay`) forwards it to the Husky's `/cmd_vel`
([ros1-bridge.md](ros1-bridge.md#3-topics)). The ROS1 bridge must forward exactly this topic to the Husky base
driver's input. On the Husky (Noetic, `husky_base`) that is usually `/cmd_vel`, which feeds the
Husky's **own** `twist_mux` (joystick > interactive markers > external `cmd_vel`), which in turn
drives `husky_velocity_controller/cmd_vel`. Confirm on the robot with `rostopic info /cmd_vel`
and `rosnode info /twist_mux` (ROS1) before the first drive. Prefer feeding the Husky's
`/cmd_vel` so the Clearpath joystick keeps priority as a local override. Never publish to
`husky_velocity_controller/cmd_vel` directly unless the Husky mux is absent.

## Behaviour and timeouts

| Event | What the robot does | Worst case |
|---|---|---|
| Key released | 3 zero commands → limiter decelerates at `decel_linear` 1.0 m/s² / `decel_angular` 3.0 rad/s² | 0.5 m/s → 0 in 0.5 s |
| Commands stop (lost packets, tab frozen) | After `cmd_timeout_s` 0.5 s the limiter ramps to 0 | 0.5 s + 0.5 s ramp |
| Switch to Auto while driving | Limiter ramps to 0 and goes silent; Nav2 is unblocked | 0.5 s ramp |
| No `/dashboard/mode` for 3 s | Mode `unknown`: teleop ramps to 0 | |
| STOP / Space | Stop lock latched: gate outputs zero at once, twist_mux blocks everything, limiter resets to 0 | one network trip |
| Heartbeat missing 1.5 s | Link lock: same as STOP but releases by itself when heartbeats return | 1.5 s + trip |
| `link_watchdog` crashes | Lock topics stop → twist_mux engages both locks after 1 s | 1 s |
| `speed_gate` or `twist_mux` crashes | Nothing reaches the Husky → Husky's own `cmd_vel` timeout stops it | Husky controller timeout (typ. 0.25-0.5 s, confirm) |
| AI gate enabled, no `/ai/speed_scale` for 1 s | Scale 0 (fail-safe) | 1 s |
| Lock released or Manual entered while a key is held | Nothing moves until all keys are released (`limited_by: rearm`) | |

### Re-arm rule

After any lock (STOP, link loss, e-stop) is released, and when switching to Manual while a drive
key is already held, the limiter ignores drive commands until it sees a zero command or a 0.5 s
gap. A key held while STOP is cleared therefore cannot make the robot jump forward. The UI
should show "Release keys" when `limited_by` is `rearm`.

### How STOP and the locks are cleared

| Lock | Engaged by | Cleared by |
|---|---|---|
| stop | `/dashboard/stop` (STOP button, Space) | `/dashboard/resume`; a real mode change (`auto` ↔ `manual`, not the 1 s repeat; parameter `clear_stop_on_mode_change`); `/dashboard/mission_cmd` `start` or `resume` (parameter `clear_stop_on_mission_start`). Not cleared by a page reload, heartbeats or `pause`/`stop` mission commands. Restarting the node clears it. |
| link | No heartbeat for `heartbeat_timeout_s`; also from boot until the first heartbeat | Automatically when heartbeats return |
| manual | Last mode was `manual` | Mode `auto` |
| estop | Husky e-stop (future) | Releasing the physical e-stop |

The dashboard should remember the selected mode across a page reload; otherwise a reload that
comes back in a different mode counts as a mode change and clears STOP.

## Mode handling and the mission

- In **Manual**, the mission must be paused. The future mission node (`/dashboard/mission_cmd`,
  not built yet) must subscribe to `/dashboard/mode` and pause Nav2 when it becomes `manual`
  (keep the remaining waypoints), and **not** resume by itself when the mode returns to `auto`:
  the operator presses Resume.
- Independently of the mission node, the `manual_mode` lock already blocks Nav2's output in
  `twist_mux` while in Manual, so even a misbehaving mission node cannot drive.
- In **Auto**, teleop commands are ignored (`limited_by: mode`).

## Parameters (defaults)

File: [`config/teleop_safety.yaml`](../ros2_ws/src/husky_teleop_safety/config/teleop_safety.yaml).

`teleop_limiter`

| Parameter | Default | Meaning |
|---|---|---|
| `max_linear` | 0.5 m/s | Hard cap 1.0 in code (higher values are clamped with a warning) |
| `max_angular` | 1.0 rad/s | Hard cap 1.5 in code |
| `accel_linear` / `decel_linear` | 0.5 / 1.0 m/s² | Speeding up / slowing down |
| `accel_angular` / `decel_angular` | 1.5 / 3.0 rad/s² | |
| `cmd_timeout_s` | 0.5 | No command → ramp to 0 |
| `mode_timeout_s` | 3.0 | No mode message → `unknown` |
| `zero_burst` | 3 | Zero twists sent after reaching 0, then silence (so Nav2 can take over after 0.5 s) |
| `rate_hz` / `state_rate_hz` | 20 / 5 | Output and `/teleop/state` rates |

`link_watchdog`

| Parameter | Default | Meaning |
|---|---|---|
| `heartbeat_timeout_s` | 1.5 | 3 missed heartbeats at 2 Hz |
| `lock_until_first_heartbeat` | true | Robot is locked from boot until a dashboard connects |
| `clear_stop_on_mode_change` | true | |
| `clear_stop_on_mission_start` | true | |
| `publish_rate_hz` | 10 | Lock keep-alive rate (twist_mux lock timeout is 1.0 s) |

`speed_gate`

| Parameter | Default | Meaning |
|---|---|---|
| `enabled` | **false** | AI scaling off until the perception and decision nodes exist. Locks still apply. |
| `scale_timeout_s` | 1.0 | Enabled and no `/ai/speed_scale` → 0 |
| `scale_rise_per_s` | 0.5 | Scale increases are rate limited; decreases are immediate |
| `input_timeout_s` | 0.25 | No twist_mux output → 3 zero twists to the Husky, then silence |
| `output_topic` | `/husky/cmd_vel` | Forwarded by `husky_ros1_relay` to the Husky `/cmd_vel`; confirm on the robot |
| `lock_topics` | `[/safety/lock/stop, /safety/lock/link]` | Locks that force zero in the gate too |

`/ai/speed_scale` is `std_msgs/msg/Float32`, 0.0-1.0 (clamped; NaN = 0).

## Keyboard map (for the dashboard)

Keys work **only in Manual mode** and **not while typing** in an input, textarea, select or
contenteditable element. Space is STOP in both modes (as today).

| Key | Action |
|---|---|
| W or ↑ | Forward (`linear.x` > 0) |
| S or ↓ | Backward (`linear.x` < 0) |
| A or ← | Turn left (`angular.z` > 0) |
| D or → | Turn right (`angular.z` < 0) |
| W+A, W+D, S+A, S+D | Drive and turn together (arc) |
| W+S or A+D | Cancel each other on that axis (0) |
| Shift (held) | Faster: suggested normal = 50% of `max_linear`/`max_angular` from `/teleop/state`, Shift = 100% |
| Space | STOP: publish `/dashboard/stop` (and zero `/cmd_vel` as today) |

UI rules: send at 20 Hz while any drive key is held, 3 zeros on release, nothing when idle. Treat
window blur, tab hidden (`visibilitychange`) and leaving Manual as "all keys released". Ignore key
auto-repeat events (track key down/up state instead). Show `/teleop/state` (mode, lock,
`limited_by`, actual speed) so the operator sees what the robot accepts, and a "Resume" button
that publishes `/dashboard/resume` while `lock` is `stop`.

## Build and run on the mini PC

```bash
sudo apt install ros-jazzy-twist-mux
cd ~/projectjob/ros2_ws          # or wherever the repo is cloned
source /opt/ros/jazzy/setup.bash
colcon build --packages-select husky_teleop_safety
colcon test --packages-select husky_teleop_safety && colcon test-result --verbose
source install/setup.bash
ros2 launch husky_teleop_safety teleop_safety.launch.py
```

## Test procedure on the robot

**Safety first:** put the Husky on blocks with **all four wheels off the ground**, keep the
physical e-stop within reach, and keep the area clear. Do the floor test only after every step
below passed on blocks.

Prerequisites: the ROS1 relay runs and forwards `/husky/cmd_vel` to the Husky input ([ros1-bridge.md](ros1-bridge.md#6-test-plan-on-the-robot) steps 1-7 passed),
rosbridge runs on port 9090, and the dashboard build with Manual mode is open. Open three SSH
terminals on the mini PC (`source /opt/ros/jazzy/setup.bash && source ~/projectjob/ros2_ws/install/setup.bash`
in each).

1. **Start the chain** (terminal 1): `ros2 launch husky_teleop_safety teleop_safety.launch.py`.
   Expect the four nodes to start, and the warning `link lock ENGAGED` is *not* printed yet
   (the link starts locked; it only logs transitions).
2. **Locked before the dashboard connects** (terminal 2):
   `ros2 topic echo /safety/lock/link` → `data: true` while no dashboard is open.
3. **Open the dashboard** (Auto mode). Terminal 2 shows `data: false`; terminal 1 logs
   `link lock released (heartbeat back)`.
4. **State** (terminal 3): `ros2 topic echo /teleop/state` → `"mode": "auto"`, `"lock": "none"`,
   `"active": false`. Press W: nothing moves, `limited_by` stays `none`/`mode`.
5. **Manual**: switch to Manual. `/teleop/state` shows `"mode": "manual"`;
   `ros2 topic echo /safety/lock/manual` → `data: true`.
6. **Drive on blocks**: hold W. Wheels spin forward and speed up smoothly over about 1 s.
   `ros2 topic echo /husky/cmd_vel` shows `linear.x` rising to 0.25 (normal) or 0.5 with Shift,
   never above 0.5. Release: wheels slow to a stop within about 0.5 s and `/husky/cmd_vel`
   goes quiet after a few zero messages. Check A/D (turn), S (back), W+A (arc).
7. **Robot-side limit**: in terminal 3 send an over-limit command by hand while in Manual:
   `ros2 topic pub -r 20 /dashboard/teleop/cmd_vel geometry_msgs/msg/Twist "{linear: {x: 3.0}}"`
   → `/husky/cmd_vel` `linear.x` is at most 0.5 and `/teleop/state` shows
   `"limited_by": "speed_limit"`. Ctrl+C: wheels stop within about 1 s (0.5 s timeout + ramp).
8. **STOP latch**: hold W, press Space. Wheels stop at once; `/teleop/state` shows
   `"lock": "stop"`; terminal 1 logs `stop lock ENGAGED`. Keep holding W and click Resume: the
   wheels must **not** move (`"limited_by": "rearm"`). Release W, press W again: drives.
   Also check that switching Auto → Manual clears a latched STOP, and that the 1 s mode repeat
   alone does not.
9. **Watchdog by network loss**: hold W in Manual, then pull the laptop's network (turn off
   Wi-Fi / unplug the 4G router's uplink / `sudo tailscale down` on the laptop). Within about
   1.5 s plus latency the wheels stop and terminal 1 logs `link lock ENGAGED (no heartbeat ...)`.
   Restore the network: the log shows `link lock released`, the wheels stay still until W is
   released and pressed again (re-arm).
10. **Watchdog by blocking** (no cable pulling): on the mini PC,
    `sudo iptables -I INPUT -p tcp --dport 9090 -j DROP` (blocks rosbridge) → same result as
    step 9. Undo with `sudo iptables -D INPUT -p tcp --dport 9090 -j DROP`.
11. **Node crash**: in another terminal `pkill -f link_watchdog` while driving on blocks → the
    wheels stop within about 1 s (twist_mux lock timeout). Restart the launch afterwards.
12. **Tab hidden**: hold W and switch browser tab / minimise: the wheels stop (dashboard sends
    zeros; the robot's 0.5 s timeout is the backup).
13. **Floor test**: only after 1-12 pass. Start with `max_linear: 0.3` in
    `config/teleop_safety.yaml` (or `ros2 launch ... params_file:=/path/to/copy.yaml`), open
    ground, one person at the e-stop.

Record what you saw (especially stop times in steps 6, 9 and 11) for the project report.

## Untested / open

- Tested in this repository only in a `ros:jazzy` container without the robot: unit tests, flake8,
  pep257 and a smoke run of the three nodes (limiter → gate directly, without `twist_mux`,
  which could not be installed there). `twist_mux` lock behaviour, the bridge and all hardware
  behaviour are untested.
- Husky input topic (`/cmd_vel` into the Husky's own `twist_mux`, or something else) and the
  Husky controller's own `cmd_vel` timeout must be confirmed on the robot.
- E-stop lock publisher (`/safety/lock/estop`) from the Husky status once the bridge runs.
