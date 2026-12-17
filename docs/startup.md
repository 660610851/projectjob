# Start-up checklist

How to bring the whole system up for a session, as it works **today** (cameras live, Husky
telemetry read from the Husky's own ROS1 rosbridge through an SSH tunnel). Steps 1 and 2 go away
once the Husky starts rosbridge by itself and the ROS1 <-> ROS2 bridge runs on the mini PC; see
[After the bridge](#after-the-bridge).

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
cameras, no Husky needed. `bash laptop/start_session.sh minipc` uses the mini PC alone (no Husky):
live GPS from the mini PC's ROS 2 rosbridge (`ws://husky-box.local:9090`, started at boot by
`husky-gps.service`) plus the cameras ([gps.md](gps.md)). Steps 1-3 below are the same thing by hand, for when something fails.

## Starts by itself

| What | Where | Check |
|---|---|---|
| go2rtc (cameras) | mini PC, `go2rtc.service` | http://husky-box.local:1984 |
| GPS driver + rosbridge (ROS 2) :9090 + rosapi | mini PC, `husky-gps.service` ([gps.md](gps.md)) | `systemctl status husky-gps`; `ros2 topic echo /fix --once` |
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
heading is odometry yaw, not true north. (GPS runs on the mini PC's ROS 2 side: `minipc` mode,
[gps.md](gps.md).) For the simulated robot instead, set `VITE_SOURCE=mock`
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

Planned (see [ros1-bridge.md](ros1-bridge.md)): the Husky starts rosbridge at boot
(`/etc/ros/noetic/ros.d/rosbridge.launch`), the `husky_ros1_relay` on the mini PC connects to it, and
rosbridge (ROS 2) runs on the mini PC, all started by systemd. Start-up then becomes: power everything (step 0), then
`npm run dev` on the laptop with `VITE_ROSBRIDGE_URL=ws://husky-box.local:9090` and
`VITE_ROS_VERSION=2`. No SSH, no tunnel.
