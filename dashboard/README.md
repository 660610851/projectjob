# Husky A200 dashboard

Operator web dashboard for the sensor box: mission map with click-to-add GPS waypoints, live
video (WebRTC from go2rtc), telemetry, and Start / Pause / STOP. React + TypeScript + Vite,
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
| `npm test` | Vitest unit tests (geo maths, waypoint reducer, mock robot, segmented-control keys) |
| `npm run preview` | Serve the built `dist/` on port 8080 |

## Configuration

Copy `.env.example` to `.env` (or `.env.local`) and edit. Values are baked in at build time.

| Variable | Default | Meaning |
|---|---|---|
| `VITE_SOURCE` | `mock` | `mock` = simulated robot, `ros` = rosbridge |
| `VITE_ROSBRIDGE_URL` | `ws://husky-box:9090` | rosbridge_server WebSocket |
| `VITE_GO2RTC_URL` | `http://husky-box:1984` | go2rtc HTTP API |
| `VITE_CAMERAS` | `front:Front,left:Left,right:Right` | Cameras as go2rtc `stream:Label`, comma separated; the first starts as the large view |
| `VITE_MOCK_VIDEO` | `false` | `true` shows real go2rtc cameras while the robot is mocked (test cameras on a laptop) |
| `VITE_GO2RTC_THUMB_SUFFIX` | (empty) | Optional low-res streams for the small views, e.g. `_lo` plays `front_lo`; empty = full stream |
| `VITE_WHEP_URL` | (empty) | Optional WHEP URL template, `{stream}` is replaced; overrides `VITE_GO2RTC_URL` |

Over Tailscale use the machine name (`husky-box`) or its `100.x` IP in these URLs.

The active source is shown in the header ("Source Mock" or "Source ROS ws://...").

### Mock vs ROS

- **Mock** (`MockSource`): drives along the waypoints at about 0.8 m/s with a limited turn rate,
  drains the battery, adds ~0.3 m GPS noise and varies link latency with occasional spikes.
  "Test link loss" in the header stops telemetry for 6 s to show the watchdog UI. There is no
  simulated camera: the video panel says so instead of showing a fake image.
- **ROS** (`RosSource`): connects to rosbridge with roslibjs, reconnects every 2 s, subscribes
  to the topics below, publishes a heartbeat at 2 Hz, and sends mission commands. roslib is loaded
  on demand, so the mock build does not download it.

## Controls and safety

- **STOP** is always visible (pinned to the bottom on phones) and bound to the **Space** key,
  except while typing in a text field. No confirmation. In ROS mode it publishes a zero
  `Twist` on `/cmd_vel` three times, sends `{"cmd":"stop"}`, and cancels the Nav2 goal if one is active.
- **Link watchdog (UI)**: if no telemetry arrives for more than 3 s the status bar shows
  `LINK LOST` (red capsule), a red banner appears, values are greyed as stale and Start is disabled.
  The robot must run its **own** watchdog on `/dashboard/heartbeat` and stop when it goes
  quiet; the dashboard cannot stop a robot it cannot reach.
- Waypoints can be added (click the map, or "Add at robot"), dragged, renamed, reordered and
  deleted while no mission is running. The plan is saved in `localStorage`.

## ROS interface

All names and types are in [`src/data/rosTopics.ts`](src/data/rosTopics.ts).

| Direction | Topic / service | Type | Notes |
|---|---|---|---|
| sub | `/fix` | `sensor_msgs/msg/NavSatFix` | Position, fix quality |
| sub | `/odometry/filtered` | `nav_msgs/msg/Odometry` | Speed, heading (ENU yaw -> compass) |
| sub | `/status` | `husky_msgs/msg/HuskyStatus` | Battery voltage (TODO: confirm via bridge) |
| sub | `/dashboard/system` | `std_msgs/msg/String` (JSON) | `cpu_pct`, `cpu_temp_c`, `upload_mbps`, `signal_dbm` |
| sub | `/dashboard/mission_state` | `std_msgs/msg/String` (JSON) | `state`, `active_index`, `total`, `distance_m` |
| pub | `/dashboard/mission_cmd` | `std_msgs/msg/String` (JSON) | `start` (with waypoints), `pause`, `resume`, `stop`, `reset` |
| pub | `/cmd_vel` | `geometry_msgs/msg/Twist` | Zero twist on STOP only |
| pub | `/dashboard/heartbeat` | `std_msgs/msg/Empty` | 2 Hz, for the robot-side watchdog |
| action | `/follow_gps_waypoints` | `nav2_msgs/action/FollowGPSWaypoints` | Used if `missionMode = 'nav2_action'` |
| service | `/rosapi/get_time` | `rosapi_msgs/srv/GetTime` | Called every 2 s to measure latency |

Mission mode is chosen in `rosTopics.ts`. The default, `'topic'`, expects a small robot-side
mission node that takes JSON commands, drives Nav2 `follow_gps_waypoints`, and publishes
`/dashboard/mission_state`. That node is needed because Nav2 has no pause.

## Video

The video panel shows every camera in `VITE_CAMERAS`: one large view and the others as small
views underneath. Pick the large view with the segmented control above it (Front | Left | Right,
built from `VITE_CAMERAS`; Tab to it, then arrow keys), or click (or Tab + Enter) a small view.
The choice is remembered. Players stay connected while views swap.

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

"Field Daylight" hybrid: Field Daylight's colours, density and contrast with iOS-style shapes.
Light by default (dark if the OS prefers dark), toggle in the header, saved in `localStorage`,
applied before first paint by an inline script in `index.html`. Tokens (colours, radii, gaps) are
in `src/styles/theme.css`; the full design rules are in `.claude/agents/ux-ui-designer.md`.

- Header: large "Husky A200" title with the mode line above it (filled mode capsule + detail in
  the same tone colour), status capsule chips on the right that wrap on phones.
- Rounded cards (14px, 1px border, no blur or soft shadow) on the page background with 12px gaps
  (8px on phones); telemetry as small rounded tiles; waypoints as an inset grouped list with
  number badges (accent = next, green = done, neutral = planned) and status text.
- Capsule buttons for map and secondary actions; Pause / Resume / Start and STOP are large 16px
  rounded rectangles. Map overlay controls are solid panels with a subtle border.
- Font stack `-apple-system, BlinkMacSystemFont, "IBM Plex Sans", system-ui, sans-serif`: SF on
  Apple devices through the system font (SF is never bundled or linked), self-hosted IBM Plex
  Sans elsewhere; IBM Plex Mono for coordinates; telemetry numbers use tabular figures.

Every text/background pair meets WCAG AA. Changes made to reach it: light `--ok` darkened to
`#147A3A`, dark red text uses `--stop-text #F87171` (the `#DC2626` fill only carries white text),
and inputs and buttons use a separate `--control-border` with at least 3:1 contrast. Filled
capsules and badges use `--on-ok` / `--on-warn` (white in light, near-black in dark), and the
selected segment is marked by a `--control-border` outline (3:1 or more against the track) and
bold text.

## Layout of `src/`

```
config.ts              env variables
data/RobotSource.ts    interface + telemetry types
data/MockSource.ts     simulated robot
data/RosSource.ts      roslibjs implementation
data/rosTopics.ts      topic names and types (edit here)
hooks/                 useRobot, useStopHotkey, useTheme, useNow
lib/                   geo maths, waypoint reducer, status helpers, segmented-control keys (+ tests)
components/            StatusBar (header), MissionMap, CameraGrid, SegmentedControl, VideoPlayer,
                       TelemetryTiles, WaypointList, Controls, LinkBanner
styles/                theme tokens and app CSS
```

## Known TODOs

- `RosSource` has not been tested against a real robot or rosbridge yet.
- Robot-side mission node (JSON commands -> Nav2 `follow_gps_waypoints`, publishes
  `/dashboard/mission_state`) and `/dashboard/system` publisher still need to be written.
- Robot-side heartbeat watchdog node (stop on missing `/dashboard/heartbeat`).
- Confirm the Husky status topic and type through the ROS1 <-> ROS2 bridge (`husky_msgs` on
  both sides), and replace the linear voltage-to-percent estimate.
- Verify the heading convention (ENU yaw from `robot_localization`, magnetic declination).
- `nav2_action` mode: Resume re-sends waypoints from `active_index`, which relies on mission state.
- Map tiles need internet; consider an offline tile cache for the test field.
