# AI perception and decision-making

How the robot uses AI to detect **people and obstacles** in its three cameras and decide to
continue, slow down, stop or ask the operator, while a separate safety layer always has the last
word. Part of the system described in [architecture.md](architecture.md).

## Principles

1. **AI for perception, rules for decisions.** AI looks at the camera images (what is there, how
   far). A rule-based state machine turns that into an action. Every action has a stated reason
   that the operator and the examiners can read.
2. **Safety never depends on AI.** STOP, the link watchdog, speed limits and the geofence are
   deterministic and override everything the AI layer does. AI can only make the robot slower or
   stop it, never faster than the configured limit.
3. **Unsure means stop and ask.** Low confidence, a dark or blurred image, or a camera that stops
   sending frames makes the robot stop (or slow, for a side camera) and ask the operator, instead of
   guessing.
4. **Measure it.** Detection quality, stopping distance and false stops are measured and reported
   (see Evaluation).

Where AI is and is not used:

| Task | AI? | Why |
|---|---|---|
| Detect people and objects in images | Yes | Images cannot be handled by fixed rules |
| Find free (drivable) space ahead | Yes | Catches obstacles that have no class name |
| Decide continue / slow / stop / ask | Rules using AI outputs | Explainable and testable |
| GPS waypoint navigation | No | `robot_localization` + Nav2 already solve it exactly |
| Motor and speed control | No | Standard controllers, must be fast and predictable |
| STOP, watchdog, speed limit, geofence | **Never** | Must work every time; overrides AI |
| Natural-language missions, event summaries (LLM) | Optional, later | Outside the control loop, needs internet |

End-to-end learned driving is out of scope: hard to test, impossible to explain, and too risky
for the project timeline.

## What is detected

### People
- YOLO (COCO class `person`) on all three cameras.
- Highest priority: a person always triggers the strictest rule for their zone.

### Obstacles
Two complementary methods, because ordinary webcams have no depth:

1. **Known objects**: YOLO COCO classes that matter outdoors: `bicycle`, `car`, `motorcycle`,
   `bus`, `truck`, `dog`, `cat`, `cow`, `horse`, `bench`, `chair`, `potted plant`, `fire hydrant`,
   `stop sign`, `suitcase`, `backpack`. The list is a parameter.
2. **Unknown obstacles** (rocks, poles, boxes, holes): a **free-space check** on the front camera.
   A lightweight segmentation model marks drivable ground; anything not drivable inside the
   robot's driving corridor (the trapezoid the robot will cover in the next few metres) is an
   obstacle. First version may use a simpler fallback (ground colour/texture model learned at
   mission start); the interface stays the same.

### Distance estimate
Without depth sensors, distance comes from the **bottom edge of the bounding box** projected onto
a flat ground plane, using each camera's height, pitch and intrinsics (calibrated once with a
checkerboard and a tape measure). This is reliable only on roughly flat ground and degrades on
slopes; the docs and the dashboard call it an estimate. Upgrade path: a depth camera or lidar
(roadmap item 7) replaces the estimate and also feeds the Nav2 costmap.

## Architecture

```
front / left / right webcams
   └─ go2rtc (video to dashboard)        └─ camera nodes ─> ROS image topics (on the robot only)
                                               │
                                     [perception node]  YOLO11n + free-space model, OpenVINO
                                               │  /perception/<cam>/detections  (vision_msgs/Detection2DArray)
                                               │  /perception/obstacles         (people + obstacles with zone and distance)
                                               │  /perception/health            (per-camera fps, brightness, blur)
                                               ▼
                                     [decision node]  state machine, parameters in YAML
                                               │  /ai/speed_scale   (0.0-1.0)
                                               │  /ai/decision      (JSON event for the dashboard)
                                               │  /ai/operator_request
                                               ▼
Nav2 ─> /nav/cmd_vel ──────────────┐ (priority 10)
teleop_limiter ─> /teleop/cmd_vel_safe ─┤ (priority 100)
                                   ▼
                             [twist_mux] ─> /cmd_vel_mux ─> [speed gate: x /ai/speed_scale] ─> /husky/cmd_vel ─> bridge ─> Husky
                                   ▲  locks: STOP (255), link watchdog (254),        ▲
                                   │  e-stop (253), manual mode (50, blocks Nav2)    └─ STOP / link locks also force 0 here
```

- **Perception node** (`ros2_ws/src/husky_perception`): OpenVINO runtime on the Core Ultra's NPU or
  Arc iGPU (pick the faster after measuring). YOLO11n at 640 px. Cameras are processed round-robin
  with priorities: front about 15 fps, left and right about 5 fps each (targets; to be measured).
- **Decision node** (`ros2_ws/src/husky_decision`): pure Python state machine, no ML, fully unit
  tested. It never publishes `cmd_vel` itself; it only scales speed (0 = stop) and pauses or resumes
  the mission.
- **Speed gate + `twist_mux`**: the gate (`speed_gate` in `ros2_ws/src/husky_teleop_safety`)
  sits **after** `twist_mux` and multiplies its output by `/ai/speed_scale`
  (`std_msgs/Float32`, 0-1), so the AI person-stop applies to Nav2 **and** to keyboard teleop
  (Manual mode, see [teleop.md](teleop.md)). The AI can still only slow or stop: the scale is
  clamped to 0-1 and increases are rate limited. The safety locks (STOP, link watchdog, e-stop)
  act in `twist_mux` and again in the gate (forced zero), never through the AI, so safety wins
  even if the AI nodes crash. Parameter `enabled` (default `false` until the perception and
  decision nodes exist); when enabled and `/ai/speed_scale` is not received for 1 s, the gate
  assumes 0 (fail-safe).

## Decision rules

States: `CLEAR` → `CAUTION` (slow) → `BLOCKED` (stopped, waiting) → `ASK_OPERATOR`; back to
`CLEAR` only after the path has been clear for `resume_clear_s`.

| Situation | Action | Default parameters |
|---|---|---|
| Person in front camera, closer than `person_stop_m` | Stop. Resume by itself when clear for `resume_clear_s` | 5.0 m, 3 s |
| Person in front camera, `person_stop_m` to `person_slow_m` | Slow to `caution_scale` | 5-10 m, 40% |
| Obstacle in the driving corridor, closer than `obstacle_stop_m` | Stop. Still blocked after `ask_after_s` → ask operator | 2.0 m, 10 s |
| Obstacle in the corridor, `obstacle_stop_m` to `obstacle_slow_m` | Slow to `caution_scale` | 2-5 m |
| Person in left/right camera closer than `side_person_m` | Slow; stop if the next turn is towards that side | 1.5 m |
| Detection confidence between `conf_min` and `conf_sure` for `unsure_s` | Slow, then ask operator if it persists | 0.35-0.6, 2 s |
| Front camera frozen, too dark or too blurred | Stop and ask operator (fail-safe) | no frame for 1 s; brightness and blur thresholds |
| Side camera frozen, dark or blurred | Slow to `caution_scale`, warn operator | |
| Perception node not running (no `/perception/health` for 2 s) | Stop and ask operator | |
| Blocked longer than `ask_after_s` | Ask operator | 10 s |

Ask-operator flow: the robot is already stopped. The dashboard shows the reason, a snapshot from
the camera that triggered it (go2rtc `/api/frame.jpeg?src=<camera>`) and three buttons:
**Continue** (ignore this obstacle for `override_s`, at `caution_scale`), **Skip waypoint**, **Stop
mission**. No answer: the robot stays stopped. Continue never disables the person-stop rule.

All thresholds live in `husky_decision/config/decision.yaml` and are logged with each decision.

## Dashboard additions

- **Detection overlays** on each camera view: boxes and labels drawn on a canvas over the WebRTC
  video from `/perception/<cam>/detections` (metadata only; video never goes through ROS). Colour
  by kind (person / obstacle), always with a text label and distance.
- **AI state** in the status bar: CLEAR / CAUTION / BLOCKED / ASK OPERATOR, with the reason.
- **Decision log** panel: time, action, reason, camera, distance, e.g.
  `14:02:11 Stop: person ahead, front camera, ~3.8 m`. Exportable for reports.
- **Ask-operator dialog** as described above; it does not block STOP.
- Mock mode simulates detections and decisions so the UI can be built before the robot is ready.

Topic and message contract to add to `dashboard/src/data/rosTopics.ts` when implemented:

| Topic | Type | Direction |
|---|---|---|
| `/perception/<cam>/detections` | `vision_msgs/Detection2DArray` | robot → dashboard |
| `/ai/decision` | `std_msgs/String` (JSON: time, state, action, reason, camera, kind, distance_m, confidence) | robot → dashboard |
| `/ai/operator_request` | `std_msgs/String` (JSON: id, reason, camera, snapshot stream) | robot → dashboard |
| `/dashboard/operator_reply` | `std_msgs/String` (JSON: id, choice: continue / skip / stop) | dashboard → robot |

## Evaluation (for the project report)

| Test | How | Target |
|---|---|---|
| Person detection vs distance | Person stands at 2, 4, 6, 8, 10 m in front of each camera, day and dusk; record a rosbag | Recall ≥ 95% within 6 m in daylight |
| Stopping distance | Drive at 0.5 and 1.0 m/s towards a person-sized dummy; measure where it stops | Stops before `person_stop_m` minus a safety margin, every run |
| Unknown obstacle | Box, pole, rock in the corridor | Stops or slows for all of them |
| False stops | Drive a clear route several times | Fewer than 1 false stop per 500 m |
| Latency | Camera frame time to `speed_scale = 0` | Under 300 ms |
| Fail-safe | Unplug a camera, kill the perception node, cover the lens | Robot stops (front) or slows (side) every time |
| Distance estimate | Compare with tape measure on flat ground | Error under 15% within 8 m |

Record each test as a rosbag so results can be replayed and the decision node re-tested offline.

## Phases

1. Perception node: people on the front camera, publish detections, measure fps on NPU vs GPU.
2. Speed gate + `twist_mux` + decision node with the person rules; unit tests; replay tests from
   rosbags.
3. Dashboard: overlays, AI state, decision log (mock first, then real topics).
4. Left/right cameras and side rules.
5. Obstacles: known classes, then the free-space check on the front camera.
6. Ask-operator flow end to end.
7. Camera calibration for distance; evaluation runs and report.

## Open questions

- Camera heights and angles on the robot (needed for distance estimates).
- Which camera, if any, is on the ESP32 servo (a moving camera needs its current angle for distance).
- Operating area: paved, grass or mixed (affects the free-space model).
- Expected people density (campus walkways vs open field) for tuning thresholds.
