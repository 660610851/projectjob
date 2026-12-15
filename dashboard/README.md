# Husky A200 dashboard

Operator web dashboard for the sensor box: mission map with click-to-add GPS waypoints, live
video (WebRTC from go2rtc), telemetry, Start / Pause / STOP, and a Manual mode for keyboard
driving. React + TypeScript + Vite,
Leaflet (`react-leaflet`) for the map, `roslibjs` for ROS. Runs against a built-in mock robot by
default, so it works with no hardware.

## Run

Requires **Node.js 22 or newer** (Vite 8, Vitest 5 and ESLint 10 need it). Ubuntu 24.04's own
`nodejs`/`npm` packages are Node 18 and too old; install Node 22 from NodeSource:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs   # includes npm
node -v                      # v22.x
```

```bash
cd dashboard
npm install
npm run dev          # http://localhost:5173 (also on the LAN / Tailscale IP)
```

Other scripts:

| Command | Does |
|---|---|
| `npm run build` | Type-check (strict) and build to `dist/` |
| `npm run lint` | ESLint (TypeScript + React hooks rules) |
| `npm test` | Vitest unit tests (geo maths, waypoint reducer, key-to-Twist logic, mock robot incl. manual driving) |
| `npm run preview` | Serve the built `dist/` on port 8080 |

## Configuration

Copy `.env.example` to `.env` (or `.env.local`) and edit. Values are baked in at build time.

| Variable | Default | Meaning |
|---|---|---|
| `VITE_SOURCE` | `mock` | `mock` = simulated robot, `ros` = rosbridge |
| `VITE_ROSBRIDGE_URL` | `ws://husky-box:9090` | rosbridge_server WebSocket |
| `VITE_ROS_VERSION` | `2` | `2` = ROS 2 rosbridge on the mini PC; `1` = a ROS1 Noetic rosbridge (type names without `/msg/`), e.g. the Husky's own for a quick test |
| `VITE_GO2RTC_URL` | `http://husky-box:1984` | go2rtc HTTP API |
| `VITE_CAMERAS` | `front:Front,left:Left,right:Right` | Cameras as go2rtc `stream:Label`, comma separated; the first starts as the large view |
| `VITE_MOCK_VIDEO` | `false` | `true` shows real go2rtc cameras while the robot is mocked (test cameras on a laptop) |
| `VITE_GO2RTC_THUMB_SUFFIX` | (empty) | Optional low-res streams for the small views, e.g. `_lo` plays `front_lo`; empty = full stream |
| `VITE_WHEP_URL` | (empty) | Optional WHEP URL template, `{stream}` is replaced; overrides `VITE_GO2RTC_URL` |

Over Tailscale use the machine name (`husky-box`) or its `100.x` IP in these URLs.

The active source is shown in the status bar ("Source: Mock" or "Source: ROS ws://...").

### Quick test against the Husky (ROS1 rosbridge)

Before the ROS1 <-> ROS2 bridge exists, the dashboard can read the Husky directly from the
rosbridge the Husky onboard PC already runs on port 9090 (ROS1 Noetic). Tested on the robot:
Link OK (~50 ms), battery voltage from `/status`, speed from `/odometry/filtered`. Heading is
odometry yaw, not true north, until GPS/IMU fusion exists; GPS, CPU, 4G and mission stay empty.

1. On the Husky (`ssh husky-a200`), check `rosnode list | grep rosbridge`. If it is missing or
   was started with a stale `ROS_HOSTNAME`/`ROS_MASTER_URI`, stop the old process holding 9090
   (`sudo ss -ltnp | grep 9090`) and run `roslaunch rosbridge_server rosbridge_websocket.launch`.
   The Husky's `~/.bashrc` must use `ROS_MASTER_URI=http://127.0.0.1:11311` and
   `ROS_IP=192.168.131.1` (its Wi-Fi IP changes).
2. On the laptop, keep a tunnel open (it prints nothing):
   `ssh -N -L 9090:127.0.0.1:9090 -J husky@husky-box.local administrator@192.168.131.1`
3. `.env.local`: `VITE_SOURCE=ros`, `VITE_ROS_VERSION=1`, `VITE_ROSBRIDGE_URL=ws://localhost:9090`,
   then restart `npm run dev`. The status bar shows `Source: ROS1 ws://localhost:9090`.

Nothing on the Husky listens to the dashboard's `/dashboard/*` topics, so the robot does not
move; STOP publishes zero `Twist` on the Husky's `/cmd_vel`, which only stops it.

### Mock vs ROS

- **Mock** (`MockSource`): drives along the waypoints at about 0.8 m/s with a limited turn rate,
  drains the battery, adds ~0.3 m GPS noise and varies link latency with occasional spikes.
  "Test link loss" in the status bar stops telemetry for 6 s to show the watchdog UI.
  In Manual mode it mirrors the robot-side teleop limiter from `docs/teleop.md`: max 0.5 m/s and
  1.0 rad/s, accel/decel ramps, 0.5 s command timeout, latched STOP, link lock during
  "Test link loss" and the re-arm rule, with unicycle kinematics (heading turns, trail is drawn),
  so you can drive the mock robot with the keyboard on the laptop. There is no
  simulated camera: the video panel says so instead of showing a fake image.
- **ROS** (`RosSource`): connects to rosbridge with roslibjs, reconnects every 2 s, subscribes
  to the topics below, publishes a heartbeat at 2 Hz, and sends mission commands. roslib is loaded
  on demand, so the mock build does not download it.

## Controls and safety

- **STOP** is always visible (pinned to the bottom on phones) and bound to the **Space** key,
  except while typing in a text field. No confirmation. In ROS mode it publishes
  `/dashboard/stop` (latches the robot's stop lock: the real stop), a zero `Twist` on `/cmd_vel`
  three times (legacy, no longer wired to the Husky), sends `{"cmd":"stop"}`, and cancels the
  Nav2 goal if one is active. A latched STOP is cleared by **Clear stop** (Manual panel,
  publishes `/dashboard/resume`), Start / Resume mission, or a real mode change.
- **Link watchdog (UI)**: if no telemetry arrives for more than 3 s the status bar shows
  `LINK LOST`, a red banner appears, values are greyed as stale and Start is disabled.
  The robot must run its **own** watchdog on `/dashboard/heartbeat` and stop when it goes
  quiet; the dashboard cannot stop a robot it cannot reach.
- Waypoints can be added (click the map, or "Add at robot"), dragged, renamed, reordered and
  deleted while no mission is running. The plan is saved in `localStorage`.

## Manual mode (keyboard teleop)

The status bar has an **Auto | Manual** switch (two buttons with `aria-pressed`, Tab + Enter).
Robot-side contract and safety chain: [`docs/teleop.md`](../docs/teleop.md).

- **Manual**: pauses a running mission first, then the mode cell shows `MANUAL · keyboard` in
  the manual colour (teal) and the waypoint list is replaced by the **Manual drive** panel.
  Start mission and Resume are disabled in Manual.
- **Auto**: never starts driving by itself; press Resume or Start.
- The mode is saved in `localStorage` (`husky-dashboard-mode`) so a reload does not flip it (on the
  robot a real mode change clears a latched STOP).

| Key | Action |
|---|---|
| W or ↑ | Forward (`linear.x` > 0) |
| S or ↓ | Reverse |
| A or ← | Turn left (`angular.z` > 0) |
| D or → | Turn right |
| W+A, W+D, S+A, S+D | Drive and turn (arc); W+S or A+D cancel on that axis |
| Shift (held) | Faster: normal = 50 % of the max speed, Shift = 100 % |
| Space | STOP (every mode) |

Rules (logic in `src/lib/teleop.ts`, tested; hook `src/hooks/useKeyboardTeleop.ts`):

- Hold to drive: `/dashboard/teleop/cmd_vel` at 20 Hz only while a drive key is held, 3 zero
  Twists on release, nothing when idle, only in Manual. Keys use the physical key
  (`KeyboardEvent.code`), so they work with a Thai keyboard layout too.
- Keys are ignored while typing in an input, textarea, select or contenteditable. In Manual the
  arrow keys never scroll the page, move a slider or change the camera selector (they drive).
- Auto-repeat never starts driving: a key held from before (Manual entered, STOP cleared) must be
  pressed again. Window blur, a hidden tab, leaving Manual, STOP and link loss count as "all keys
  released" (zeros are sent, then nothing). Link lost while in Manual shows the red banner and
  "Keyboard commands stopped" in the panel.
- **Max speed** slider 0.1-1.0 m/s (default 0.5, step 0.1; saved as `husky-dashboard-max-speed`).
  Angular limit = 2 x linear, capped at 1.5 rad/s. The robot enforces its own limits (default
  0.5 m/s, 1.0 rad/s); if the slider is above the robot limit the panel says so. Adjust it with the
  mouse/touch or PageUp/PageDown/Home/End (arrow keys drive in Manual).
- The panel shows the held keys (lit in teal and in words, e.g. "Forward + Right · fast"), the
  commanded vs robot-output linear/angular from `/teleop/state`, odometry speed, robot limit,
  `limited_by` and lock, a state badge (READY, DRIVING, STOP LATCHED, RELEASE KEYS, LINK LOST),
  "Release keys to drive" when the robot reports `rearm`, and **Clear stop** while STOP is latched.
  `/teleop/state` older than 2 s is shown as missing.
- **Phones** (touch-only, `(hover: none) and (pointer: coarse)`): the panel is read-only with a note
  that driving needs a keyboard; there is no touch driving. STOP works everywhere.

## ROS interface

All names and types are in [`src/data/rosTopics.ts`](src/data/rosTopics.ts).

| Direction | Topic / service | Type | Notes |
|---|---|---|---|
| sub | `/fix` | `sensor_msgs/msg/NavSatFix` | Position, fix quality |
| sub | `/odometry/filtered` | `nav_msgs/msg/Odometry` | Speed, heading (ENU yaw -> compass) |
| sub | `/status` | `husky_msgs/msg/HuskyStatus` | Battery voltage (TODO: confirm via bridge) |
| (sub) | `/husky/relay_state` | `std_msgs/msg/String` (JSON) | In `rosTopics.ts` only, not used yet: mini PC <-> Husky relay link (`connected`, `msg_age_s`, `last_error`); ROS 2 path only |
| sub | `/dashboard/system` | `std_msgs/msg/String` (JSON) | `cpu_pct`, `cpu_temp_c`, `upload_mbps`, `signal_dbm` |
| sub | `/dashboard/mission_state` | `std_msgs/msg/String` (JSON) | `state`, `active_index`, `total`, `distance_m` |
| pub | `/dashboard/mission_cmd` | `std_msgs/msg/String` (JSON) | `start` (with waypoints), `pause`, `resume`, `stop`, `reset` |
| pub | `/cmd_vel` | `geometry_msgs/msg/Twist` | Zero twist on STOP only (legacy, not wired to the Husky any more) |
| pub | `/dashboard/stop` | `std_msgs/msg/Empty` | STOP: latches the robot-side stop lock |
| pub | `/dashboard/resume` | `std_msgs/msg/Empty` | Clear stop |
| pub | `/dashboard/mode` | `std_msgs/msg/String` | `auto` / `manual`, on change and every 1 s |
| pub | `/dashboard/teleop/cmd_vel` | `geometry_msgs/msg/Twist` | Manual only: 20 Hz while a key is held, 3 zeros on release |
| sub | `/teleop/state` | `std_msgs/msg/String` (JSON) | `mode`, `active`, `limited_by`, `max_linear`, `max_angular`, `lock`, `linear`, `angular` |
| pub | `/dashboard/heartbeat` | `std_msgs/msg/Empty` | 2 Hz, for the robot-side watchdog |
| action | `/follow_gps_waypoints` | `nav2_msgs/action/FollowGPSWaypoints` | Used if `missionMode = 'nav2_action'` |
| service | `/rosapi/get_time` | `rosapi_msgs/srv/GetTime` | Called every 2 s to measure latency |

Mission mode is chosen in `rosTopics.ts`. The default, `'topic'`, expects a small robot-side
mission node that takes JSON commands, drives Nav2 `follow_gps_waypoints`, and publishes
`/dashboard/mission_state`. That node is needed because Nav2 has no pause.

## Video

The video panel shows every camera in `VITE_CAMERAS`: one large view and the others as small
views underneath. Choose the large view with the **Front | Left | Right** selector above it (a
radiogroup generated from `VITE_CAMERAS`: one Tab stop, arrow keys and Home/End; in Manual mode the
arrows drive, so use Home/End or click) or by clicking (or Tab + Enter) a small view. Both stay in
sync and the choice is remembered (`localStorage` key `husky.mainCamera`). Players stay connected
while views swap.

Bandwidth: three streams at once over 4G add up (three 720p streams are about 6-12 Mbps). Give
each camera a second, low-resolution go2rtc stream (e.g. `front_lo` at 480x270, 15 fps,
~300 kbps) and set `VITE_GO2RTC_THUMB_SUFFIX=_lo`, so only the large view is full quality.
With a suffix set, swapping views reconnects the two players involved (about a second).

To try the cameras without the robot, run go2rtc on the same machine with
`video/go2rtc.example.yaml` (see `video/README.md`), then create `.env.local` with
`VITE_GO2RTC_URL=http://localhost:1984` and `VITE_MOCK_VIDEO=true`, and restart `npm run dev`.

Each view is a `VideoPlayer`, which creates a receive-only `RTCPeerConnection`, POSTs the SDP offer
(`Content-Type: application/sdp`) to `VITE_GO2RTC_URL/api/webrtc?src=<stream>`
(or to `VITE_WHEP_URL`), and plays the SDP answer. The overlay shows resolution, fps and an
approximate latency (half the ICE round trip plus the jitter buffer, so capture and encode
delay are not included). If it fails, it shows the reason and retries every 5 s.

go2rtc must allow the dashboard's origin (CORS). If the dashboard is served from a different
host or port than go2rtc, check `api: origin: "*"` in `go2rtc.yaml`.

## Serve from the mini PC

Build once (on the laptop or the mini PC), then serve `dist/` as static files on port 8080:

```bash
VITE_SOURCE=ros npm run build
npx serve -s dist -l 8080          # quick option
```

Or with Caddy (`/etc/caddy/Caddyfile`):

```
:8080 {
    root * /home/husky/projectjob/dashboard/dist
    try_files {path} /index.html
    file_server
}
```

Then open `http://husky-box:8080` from the laptop or phone over Tailscale. Fonts are bundled
(`@fontsource`), so the UI works offline. Map tiles come from OpenStreetMap and need internet;
the map stays usable (markers, trail) without them.

## Theme

"Field Daylight": light by default (dark if the OS prefers dark), toggle in the status bar,
saved in `localStorage`, applied before first paint by an inline script in `index.html`.
Tokens are in `src/styles/theme.css`. Every text/background pair meets WCAG AA. Changes made to
reach it: light `--ok` darkened to `#147A3A`, dark red text uses `--stop-text #F87171` (the
`#DC2626` fill only carries white text), and inputs and buttons use a separate `--control-border`
with at least 3:1 contrast.

Manual mode adds `--manual` (light `#0F766E`, dark `#2DD4BF`) with `--on-manual` (white / `#0B1220`):
manual text on panel 5.47:1 light / 9.07:1 dark, on bg 4.88 / 9.81, on panel-2 5.10 / 9.46; text on
a lit key or the selected Manual button 5.47 / 10.06. Selected segmented options use the accent
fill (6.70 / 7.52) plus bold text, so the state is never colour only.

Map: the robot marker is 26 px (smaller than the 30 px waypoint badges, so it does not hide
waypoint 1's number on phones) and always drawn on top.

## Layout of `src/`

```
config.ts              env variables
data/RobotSource.ts    interface + telemetry types
data/MockSource.ts     simulated robot
data/RosSource.ts      roslibjs implementation
data/rosTopics.ts      topic names and types (edit here)
hooks/                 useRobot, useStopHotkey, useKeyboardTeleop, useTheme, useNow, useMediaQuery
lib/                   geo maths, waypoint reducer, status helpers, teleop (key -> Twist, /teleop/state) (+ tests)
components/            StatusBar, MissionMap, CameraGrid, SegmentedControl, VideoPlayer, TelemetryTiles,
                       WaypointList, ManualDrivePanel, Controls, LinkBanner
styles/                theme tokens and app CSS
```

## Known TODOs

- `RosSource` has not been tested against a real robot or rosbridge yet.
- Robot-side mission node (JSON commands -> Nav2 `follow_gps_waypoints`, publishes
  `/dashboard/mission_state`) and `/dashboard/system` publisher still need to be written.
- Robot-side heartbeat watchdog: written in `ros2_ws/src/husky_teleop_safety` (`link_watchdog`),
  not yet tested with this dashboard over rosbridge.
- Manual mode against the real robot: follow the on-robot test procedure in `docs/teleop.md`
  (wheels off the ground first).
- Confirm the Husky status topic and type through the ROS1 <-> ROS2 bridge (`husky_msgs` on
  both sides), and replace the linear voltage-to-percent estimate.
- Verify the heading convention (ENU yaw from `robot_localization`, magnetic declination).
- `nav2_action` mode: Resume re-sends waypoints from `active_index`, which relies on mission state.
- Map tiles need internet; consider an offline tile cache for the test field.
