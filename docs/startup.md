# Start-up checklist

How to bring the whole system up for a session, as it works **today** (cameras live, Husky
telemetry read from the Husky's own ROS1 rosbridge through an SSH tunnel). This stays the working
path until the ROS1 <-> ROS2 relay (written, not yet tested on the robot) passes its on-robot test;
then steps 1 and 2 go away, see [After the bridge](#after-the-bridge).

```
[Laptop] ~~phone hotspot Wi-Fi~~> [Mini PC husky-box] ==LAN enp86s0==> [Husky cpr-a200-1068]
 dashboard :5173                    go2rtc :1984           192.168.131.10 -> 192.168.131.1
 tunnel localhost:9090 ------------------------------------------------> rosbridge :9090
```

## Quick start (one command)

Once per laptop (writes `~/.ssh/config` and copies an SSH key; asks each password one last time):

```bash
cd ~/projectjob && bash laptop/setup_ssh.sh
```

Every session, after [step 0](#0-hardware):

```bash
cd ~/projectjob && bash laptop/start_session.sh
```

It checks the mini PC and the Husky, starts rosbridge on the Husky (restarting a stale one on port
9090), opens the tunnel, checks go2rtc and runs the dashboard at http://localhost:5173 with the
right settings (no need to edit `.env.local`; only `VITE_CAMERAS` is read from it). Ctrl+C quits
and closes the tunnel. `bash laptop/start_session.sh mock` runs the simulated robot with the real
cameras, no Husky needed. Steps 1-3 below are the same thing by hand, for when something fails.

## Starts by itself

| What | Where | Check |
|---|---|---|
| go2rtc (cameras) | mini PC, `go2rtc.service` | http://husky-box.local:1984 |
| LAN IP `192.168.131.10` | mini PC, NetworkManager profile `husky-lan` | `ping -c 3 192.168.131.1` on the mini PC |
| Husky base, LiDAR and rosbridge | Husky, `ros.service` (launches every file in `/etc/ros/noetic/ros.d/`, incl. `rosbridge.launch`) | `rosnode list` on the Husky shows `/rosbridge_websocket`, `/rosapi`; `rostopic list` shows `/status`, `/odometry/filtered` |

## 0. Hardware

1. Turn on the phone hotspot; join it with the laptop.
2. Cable the mini PC's `enp86s0` port to the Husky computer's LAN port. Plug in the cameras.
3. Power the Husky, then the mini PC. Wait 1-2 minutes.

## 1. rosbridge on the Husky (laptop terminal 1)

Rosbridge now starts with the Husky (`ros.service`); this step is only a check. If it is missing,
`sudo systemctl restart ros` on the Husky restarts the base and rosbridge (robot parked: the base
stops for about 30 s), or start it by hand as below.

```bash
ssh -J husky@husky-box.local administrator@192.168.131.1
```

(or `ssh husky-a200` with the laptop `~/.ssh/config` from the [README](../README.md)). Then:

```bash
rosnode list | grep rosbridge
```

- `/rosbridge_websocket` listed: go to step 2.
- Not listed: start it and leave this window open:

  ```bash
  roslaunch rosbridge_server rosbridge_websocket.launch
  ```

- `Address already in use`: a stale rosbridge (started with an old IP) holds port 9090. Find it
  with `sudo ss -ltnp | grep 9090`, check it is rosbridge with `ps -o pid,user,lstart,cmd -p <pid>`,
  `kill <pid>`, then run the `roslaunch` above.

The Husky's `~/.bashrc` must have `ROS_MASTER_URI=http://127.0.0.1:11311` and
`ROS_IP=192.168.131.1` and no `ROS_HOSTNAME` (check with `env | grep ROS_`): its Wi-Fi IP changes.

## 2. Tunnel to rosbridge (laptop terminal 2)

```bash
ssh -N -L 9090:127.0.0.1:9090 -J husky@husky-box.local administrator@192.168.131.1
```

It asks for the mini PC password, then the Husky password, then prints nothing. That is normal:
leave it open. Ctrl+C closes the tunnel.

## 3. Dashboard (laptop terminal 3)

`dashboard/.env.local` on the laptop:

```
VITE_SOURCE=ros
VITE_ROS_VERSION=1
VITE_ROSBRIDGE_URL=ws://localhost:9090
VITE_GO2RTC_URL=http://husky-box.local:1984
VITE_CAMERAS=front:Front,left:Left
```

```bash
cd ~/projectjob/dashboard && npm run dev
```

Open http://localhost:5173. Expect `Source: ROS1 ws://localhost:9090`, Link OK, the Husky's battery
voltage, speed 0.00 when parked, and the camera views. GPS, CPU, 4G and mission stay empty for now;
heading is odometry yaw, not true north. For the simulated robot instead, set `VITE_SOURCE=mock`
and `VITE_MOCK_VIDEO=true`, then restart `npm run dev` (it reads `.env.local` only at start).

## Troubleshooting

| Symptom | Check |
|---|---|
| Cannot SSH to the mini PC | Laptop and mini PC on the same hotspot; `ssh husky@husky-box.local` |
| Mini PC cannot reach the Husky | On the mini PC: `ping -c 3 192.168.131.1`; cable in the Husky computer's port, Husky on; `nmcli connection up husky-lan` |
| `ssh 192.168.131.1` from the laptop hangs | The laptop has no route to that network: use `-J husky@husky-box.local` |
| `Source: Mock` | `.env.local` not updated, or `npm run dev` not restarted |
| LINK LOST | Tunnel (step 2) or rosbridge (step 1) closed |
| Camera says `go2rtc answered HTTP 500` | Cameras plugged in? On the mini PC: `ls /dev/v4l/by-id/`, `journalctl -u go2rtc -n 20 --no-pager` |
| Video lags or stutters | Phone hotspot overloaded: `ping husky-box.local` from the laptop; see [video/README.md](../video/README.md) |
| `npm run dev`: another Vite dev process | An old one is still running: Ctrl+C it, or `kill <pid>` from the message |

## Shut down

1. Mini PC: `sudo poweroff`.
2. Husky: SSH in, `sudo poweroff`, then switch the robot off.

Do not run `do-release-upgrade` on the mini PC even though the login banner offers Ubuntu 26.04:
ROS 2 Jazzy needs 24.04.

## After the bridge

Status: the relay `husky_ros1_relay` is written and its systemd unit can be installed with
`minipc/setup_ros_services.sh`, but it has **not been tested on the robot**: run the test plan in
[ros1-bridge.md](ros1-bridge.md#6-test-plan-on-the-robot) first, and keep using steps 1-3 above
until it passes.

Target start-up: the Husky starts rosbridge at boot (`/etc/ros/noetic/ros.d/rosbridge.launch`, done),
`husky-ros1-relay.service` on the mini PC connects to it, and rosbridge (ROS 2) runs on the mini PC
(`husky-rosbridge.service`), all started by systemd
(`sudo bash minipc/setup_ros_services.sh relay rosbridge`, plus `teleop-safety` for driving). Start-up
then becomes: power everything (step 0), then `npm run dev` on the laptop with
`VITE_ROSBRIDGE_URL=ws://husky-box.local:9090` and `VITE_ROS_VERSION=2`. No SSH, no tunnel.

Checks on the mini PC: `systemctl status husky-ros1-relay`, `journalctl -u husky-ros1-relay -n 20`
(`rosbridge link UP`), and
`ros2 topic echo --once /husky/relay_state --field data` (`"connected":true`).

| Symptom (relay path) | Check |
|---|---|
| `/husky/relay_state` says `"connected":false` | `last_error` in the same message; `nc -zv 192.168.131.1 9090` on the mini PC; Husky rosbridge running (step 1) |
| Relay log: `cannot republish /status as husky_msgs/msg/HuskyStatus` | The Husky's `HuskyStatus` differs from `ros2_ws/src/husky_msgs/msg/HuskyStatus.msg`: compare with `rosmsg show husky_msgs/HuskyStatus` |
| Service does not start | `journalctl -u husky-ros1-relay -n 50 --no-pager`; workspace built (`colcon build --packages-select husky_msgs husky_ros1_relay`) |

What the dashboard needs for this path (not done yet): only the settings above
(`VITE_ROS_VERSION=2`, URL of the mini PC); `laptop/start_session.sh` still opens the SSH tunnel to
the Husky and needs a mode for the mini PC rosbridge; a "Husky link" indicator could read
`/husky/relay_state` (`rosTopics.relayState`).
