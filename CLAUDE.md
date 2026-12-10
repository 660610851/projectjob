# CLAUDE.md

Context for Claude Code sessions working on this repository. Read `README.md` for the full project description.

## Project

Senior project: a sensor box on a Clearpath Husky A200. A mini PC on the robot reads a camera, GPS and an ESP32 (camera servo), runs object/road detection and decision-making, and talks to the Husky's onboard PC. An operator laptop shows a realtime web dashboard.

```
[Laptop: dashboard]  <-WiFi->  [Mini PC: ROS 2 Jazzy]  <-LAN->  [Husky onboard PC: ROS1 Noetic]
```

## Fixed facts (do not change without asking)

- Mini PC: MSI Cubi NUC AI (Core Ultra 7 155H, 16 GB), Ubuntu 24.04 LTS (`noble`), dual boot with Windows.
- Hostname `husky-box`, user `husky`, reachable as `husky-box.local` (avahi) over the phone hotspot.
- ROS 2 **Jazzy** (`ros-base`, headless, no GUI packages) on the mini PC. `ROS_DOMAIN_ID=42` everywhere (mini PC, laptop, dashboard).
- Husky onboard PC runs ROS1 **Noetic**; it is reached through a ROS1 <-> ROS2 bridge running in **Docker** on the mini PC.
- Never suggest `do-release-upgrade`: Jazzy requires Ubuntu 24.04.
- User `husky` is in groups `docker`, `dialout` (serial: ESP32, GPS) and `video` (camera).

## Repository layout

- `README.md`: project overview, mini PC setup, BIOS notes, progress checklist.
- `minipc/setup_minipc.sh`: one-time, idempotent setup of the mini PC (system update, ROS 2 Jazzy, Docker, groups, `.bashrc`). Run with `sudo bash minipc/setup_minipc.sh`.
- `.gitattributes`: forces LF line endings for `*.sh` (scripts are edited on Windows too).

## Conventions

- Shell scripts: `bash`, `set -euo pipefail`, safe to re-run, LF line endings.
- Scripts and code run on the mini PC itself; this cloud session cannot reach the robot, so hardware steps must be tested by the user.
- Keep the README "Progress" checklist up to date when a milestone is done.
- Docs and comments in English; the user may write to Claude in Thai.

## Status / next steps

- [x] Mini PC: Ubuntu dual boot, headless SSH, ROS 2 Jazzy, Docker
- [ ] ROS1 <-> ROS2 bridge to the Husky onboard PC (Docker)
- [ ] Camera, GPS and ESP32 servo nodes (ROS 2)
- [ ] Web dashboard on the laptop
