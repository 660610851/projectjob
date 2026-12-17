# Husky A200 sensor box

Senior project: a sensor box mounted on a Clearpath Husky A200 (camera, GPS, ESP32 camera servo) with a mini PC that runs detection and decision-making on the robot, plus a realtime web dashboard on an operator laptop.

The dashboard lives in [`dashboard/`](dashboard/README.md) (`cd dashboard && npm install && npm run dev`).

## System

```
[Laptop: dashboard]  <-WiFi->  [Mini PC: ROS 2 Jazzy]  <-LAN->  [Husky onboard PC: ROS1 Noetic]
                                 - camera, GPS, ESP32              - motor driver, odometry
                                 - object/road detection
                                 - ROS1 <-> ROS2 relay (native)
```

## Mini PC

| Item | Value |
|---|---|
| Hardware | MSI Cubi NUC AI (PRO MTL-H, Core Ultra 7 155H, 16 GB, 1 TB) |
| OS | Ubuntu 24.04 LTS, dual boot with Windows (Ubuntu boots by default) |
| Hostname / user | `husky-box` / `husky` |
| ROS | ROS 2 Jazzy (`ros-base`), `ROS_DOMAIN_ID=42` |
| Other | Docker Engine, SSH, avahi (`husky-box.local`) |

Do **not** run `do-release-upgrade`: ROS 2 Jazzy needs Ubuntu 24.04.

### Headless use

Full start-up checklist for a session (Husky, tunnel, dashboard): [docs/startup.md](docs/startup.md). From the laptop the whole session starts with `bash laptop/start_session.sh` (after `bash laptop/setup_ssh.sh` once).

1. Turn on the phone hotspot the mini PC is saved to, and join it with the laptop.
2. Power the mini PC (BIOS is set to power on when AC is applied).
3. Wait about a minute, then `ssh husky@husky-box.local`.
4. Shut down with `sudo poweroff`.

### Set up a fresh mini PC

After installing Ubuntu 24.04 and `openssh-server`:

```bash
sudo bash minipc/setup_minipc.sh
```

It updates the system, installs ROS 2 Jazzy and Docker, adds the user to `docker`, `dialout` and `video`, and adds ROS to `~/.bashrc`. Safe to re-run.

### Husky onboard PC over LAN

The Husky onboard PC (`cpr-a200-1068`, Ubuntu 20.04, ROS1 Noetic, user `administrator`, Clearpath
default password) has a fixed LAN IP **192.168.131.1**; its Wi-Fi IP changes, so use the cable.
Plug the mini PC's `enp86s0` port into the Husky computer and run once:

```bash
sudo bash minipc/setup_husky_lan.sh
```

It gives the mini PC `192.168.131.10/24` on that port (NetworkManager profile `husky-lan`, no
gateway, so the internet stays on Wi-Fi) and connects by itself whenever the cable is in.
The laptop has no LAN port: it reaches the Husky through the mini PC. Add to `~/.ssh/config` on
the laptop, then run `ssh husky-a200`:

```
Host husky-box
  HostName husky-box.local
  User husky

Host husky-a200
  HostName 192.168.131.1
  User administrator
  ProxyJump husky-box
```

On the Husky, `ros.service` (Clearpath robot_upstart) starts the base, the VLP-16 and rosbridge
(port 9090) at boot from the launch files in `/etc/ros/noetic/ros.d/`. Rosbridge was added once with:

```bash
printf '<launch>\n  <include file="$(find rosbridge_server)/launch/rosbridge_websocket.launch"/>\n</launch>\n' | sudo tee /etc/ros/noetic/ros.d/rosbridge.launch
sudo systemctl restart ros
```

(undo: `sudo rm /etc/ros/noetic/ros.d/rosbridge.launch && sudo systemctl restart ros`).
`husky_core.service` fails at boot because it duplicates `ros.service` (port 11311 in use); ignore it.

BIOS notes (MSI): Boot > UEFI Hard Disk Drive BBS Priorities must list `ubuntu` first, or the firmware keeps booting Windows. Advanced > Power Management: Restore after AC Power Loss = Power On, ErP Ready = Disabled.

## Progress

Design and full roadmap: [docs/architecture.md](docs/architecture.md).

- [x] Mini PC: Ubuntu dual boot, headless SSH, ROS 2 Jazzy, Docker
- [ ] Connect mini PC to the Husky onboard PC (ROS1 bridge): LAN link and SSH done (`minipc/setup_husky_lan.sh`), bridge to do
- [ ] Camera, GPS, ESP32 servo nodes: GPS package `husky_gps` + rosbridge on the mini PC, started at boot by `husky-gps.service` ([docs/gps.md](docs/gps.md)), service tested after a reboot, `/fix` at 1 Hz in the dashboard indoors (no fix), outdoor fix to test
- [x] Dashboard v1 with mock data: map, waypoints, video player, telemetry, STOP ([dashboard/](dashboard/README.md))
- [ ] AI detection of people and obstacles + rule-based decisions ([docs/ai-decision.md](docs/ai-decision.md))
- [ ] Keyboard teleop (Manual mode): robot-side safety chain written and unit tested, robot test pending ([docs/teleop.md](docs/teleop.md))
- [ ] Dashboard connected to the real robot (rosbridge, go2rtc, robot-side mission node and watchdog): cameras live via go2rtc; Husky battery, speed and link read live from the Husky's ROS1 rosbridge (`VITE_ROS_VERSION=1`, test path); mission node and watchdog to do
