# GPS (NEO-M8N) and live position on the dashboard

The u-blox NEO-M8N module is plugged into the mini PC by USB. ROS 2 package
`ros2_ws/src/husky_gps` runs the standard NMEA driver (`nmea_navsat_driver`, executable
`nmea_serial_driver`) and publishes the position on `/fix` (`sensor_msgs/msg/NavSatFix`, frame
`gps_link`), the topic the dashboard map reads (`dashboard/src/data/rosTopics.ts`).
`gps_dashboard.launch.py` also starts rosbridge (WebSocket, port 9090) and rosapi on the mini PC,
so the dashboard can show the GPS with the mini PC alone, Husky not connected. The systemd service
`husky-gps.service` runs that launch at every boot (installed by `minipc/setup_gps.sh`, like
go2rtc).

```
[Laptop dashboard] --ws://husky-box.local:9090--> [Mini PC: rosbridge + rosapi + nmea_serial_driver] --USB--> NEO-M8N
```

## Hardware on husky-box

| | |
|---|---|
| USB adapter on the GPS board | Silicon Labs CP2102 USB-UART, `lsusb` ID `10c4:ea60`, USB serial `0001` |
| Device | `/dev/ttyUSB0`; stable name `/dev/serial/by-id/usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_Controller_0001-if00-port0` (default `port` in `config/gps.yaml`) |
| Serial | 9600 baud (NEO-M8N default), clean NMEA, talker `GN` (GPS + GLONASS): `$GNRMC`, `$GNGGA`, `$GNGSA`, `$GPGSV`, `$GLGSV`, `$GNGLL`, `$GNVTG`. The driver accepts `GN`, `GP` and `GL` sentences |

`10c4:ea60` and serial `0001` are generic: many ESP32 boards use the same CP2102 with the same
serial. If the ESP32 servo board is one of them, both get the same `/dev/serial/by-id/` name. Then
use the physical USB port name instead (`ls -l /dev/serial/by-path/`, keep the GPS in that port)
with `port:=/dev/serial/by-path/...`.

Optional `/dev/gps` (udev, `minipc/setup_gps.sh`): made automatically for a u-blox with native USB
(VID `1546`, `/dev/ttyACM*`). For the CP2102 board, only on request:
`sudo GPS_USB_ID=10c4:ea60 GPS_USB_SERIAL=0001 bash minipc/setup_gps.sh` (then `port:=/dev/gps`).
Same ESP32 caveat. The rules also tell ModemManager to leave the port alone.

## Install once (mini PC)

On the mini PC (SSH in as `husky`). Stop any rosbridge, `ros2 launch husky_gps ...` or
`nmea_serial_driver` you started by hand first (Ctrl+C): the serial port and port 9090 can only be
used once.

```bash
cd ~/projectjob && git pull
cd ~/projectjob/ros2_ws && colcon build --symlink-install   # as husky, not sudo
cd ~/projectjob && sudo bash minipc/setup_gps.sh            # apt, udev, dialout, ufw 9090, service
```

`setup_gps.sh` stops with the `colcon build` command if the workspace is not built yet. At the end
it prints `systemctl status husky-gps`: expect `active (running)`.

From then on GPS + rosbridge start by themselves at boot: power on, wait about a minute, and run
the laptop command below. Nothing to start by hand on the mini PC.

## Service husky-gps

| | |
|---|---|
| What runs | `ros2 launch husky_gps gps_dashboard.launch.py` as user `husky`, `ROS_DOMAIN_ID=42` |
| State | `systemctl status husky-gps` |
| Logs | `journalctl -u husky-gps -f` (expect `Successfully connected to /dev/serial/by-id/... at 9600.` and `Rosbridge WebSocket server started on port 9090`) |
| Restart | `sudo systemctl restart husky-gps` (needed after `git pull` + `colcon build --symlink-install` when `ros2_ws` changed) |
| Stop for now / for good | `sudo systemctl stop husky-gps` / `sudo systemctl disable --now husky-gps` (`sudo systemctl enable --now husky-gps` turns it back on) |

- The service holds the GPS serial port and port 9090. A hand-run `ros2 launch husky_gps ...`,
  `nmea_serial_driver` or rosbridge fails while it runs (`Address already in use`, `Device or
  resource busy`): stop the service first.
- No GPS plugged in: the service still runs and rosbridge stays on 9090; the driver logs `Could
  not open serial port` every few seconds and connects when the GPS is plugged in. A crashed
  rosbridge restarts by itself too; if the whole launch exits, systemd restarts it after 5 s.
- Other port: edit `port` in `ros2_ws/src/husky_gps/config/gps.yaml` (with `--symlink-install` no
  rebuild needed), then `sudo systemctl restart husky-gps`.
- By hand instead of the service (service stopped):
  `source ~/projectjob/ros2_ws/install/setup.bash && ros2 launch husky_gps gps_dashboard.launch.py`
  (optional `port:=/dev/ttyUSB0`); GPS only, no rosbridge: `ros2 launch husky_gps gps.launch.py`.

## Check and view

On the mini PC:

```bash
source /opt/ros/jazzy/setup.bash && source ~/projectjob/ros2_ws/install/setup.bash
ros2 topic echo /fix --once
ros2 topic echo /fix --field status.status     # -1 no fix, 0 fix, 1 SBAS, 2 GBAS
```

On the laptop:

```bash
cd ~/projectjob && git pull && bash laptop/start_session.sh minipc
```

It checks that `husky-box.local:9090` answers and runs the dashboard (http://localhost:5173) with
`VITE_SOURCE=ros VITE_ROS_VERSION=2 VITE_ROSBRIDGE_URL=ws://husky-box.local:9090` and the go2rtc
cameras. The robot marker appears on the map once the GPS has a fix. Battery, speed, mission and
teleop stay empty (no Husky, no robot-side nodes yet).

## What to expect

- **Indoors: no fix.** `status: -1`, latitude/longitude/altitude `.nan`, huge covariance. rosbridge
  sends NaN as `null`; the dashboard skips such messages, so nothing shows on the map. That is
  normal, not a fault.
- **Outdoors, open sky:** cold start takes about 30 s to a few minutes (longer the first time or
  after days off). Status becomes `0` (fix), lat/lon real numbers, the marker appears. Near
  buildings or trees, expect 2-5 m error and jumps.
- The antenna (ceramic patch) must face the sky with nothing metal above it.
- Heading on the map does not come from this GPS (see `docs/architecture.md`: IMU needed).

## Troubleshooting

| Symptom | Check |
|---|---|
| `Could not open serial port ... No such file or directory` (repeats every few seconds) | GPS unplugged or another name: `ls -l /dev/serial/by-id/`, then `port:=...`. The driver restarts by itself (respawn) |
| `Permission denied` on the port | `id` must list `dialout`; `sudo usermod -aG dialout husky`, log out and in |
| `Device or resource busy` | Something else holds the port: `sudo fuser -v /dev/ttyUSB0` (a second driver, `cat`, ModemManager) |
| No `/fix` at all, or `Value error` warnings | Look at the raw data: `timeout 5 cat /dev/ttyUSB0` must show lines like `$GNGGA,...`. Garbage = wrong baud: try `baud:=38400` or `baud:=115200` (only if the module was reconfigured) |
| `/fix` status stays -1 outdoors | Wait a few minutes with open sky; `cat` shows `$GNGGA` with `0` in the 6th field and `00` satellites while searching. Check the antenna cable on the board |
| `start_session.sh minipc`: nothing answers on 9090 | `systemctl status husky-gps` and `journalctl -u husky-gps -n 30` on the mini PC; laptop on the same hotspot? `sudo ufw status` (setup_gps.sh opens 9090 if ufw is active) |
| `Address already in use` / `Device or resource busy` | `husky-gps` already runs: use it, or `sudo systemctl stop husky-gps` before running by hand |
| Dashboard shows `Source: ROS2` but no marker | No fix yet (see above); `ros2 topic echo /fix --field status.status` |

## Tomorrow: with the Husky

Two rosbridges exist until the `husky_ros1_relay` is built (`docs/ros1-bridge.md`):

- Husky ROS1 rosbridge `192.168.131.1:9090` (battery, speed, odometry), reached by the laptop
  through the SSH tunnel on `localhost:9090` (`start_session.sh robot`).
- Mini PC ROS 2 rosbridge `husky-box.local:9090` (GPS, later all ROS 2 nodes).

They do not collide (different machines; the tunnel listens on the laptop's localhost), but the
dashboard connects to one rosbridge at a time: `start_session.sh robot` shows Husky telemetry
without GPS, `start_session.sh minipc` shows GPS without Husky telemetry. Once the relay brings the
Husky topics into ROS 2 on the mini PC, `minipc` mode shows everything and the tunnel goes away.

## Tested

- On husky-box: the CP2102 board gives clean NMEA at 9600 (`cat`); `ros2 run nmea_navsat_driver
  nmea_serial_driver --ros-args -p port:=/dev/serial/by-id/usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_Controller_0001-if00-port0 -p baud:=9600 -p frame_id:=gps_link`
  publishes `/fix` (indoors: status -1, NaN); rosbridge (`rosbridge_websocket_launch.xml`) with a
  fake `/fix` showed the point on the dashboard with `VITE_ROS_VERSION=2`,
  `ws://husky-box.local:9090`.
- In a `ros:jazzy` container (no hardware): `husky_gps` builds; `gps_dashboard.launch.py` with a
  pseudo-terminal fed NMEA sentences publishes `/fix` (frame `gps_link`) and serves it through
  rosbridge with `/rosapi/get_time`; the exact no-fix sentences captured on husky-box give status
  -1 with `null` lat/lon over rosbridge; a missing port gives a clear error and a respawn.
- In the container: the exact `ExecStart` command with no GPS keeps rosbridge + rosapi answering
  while the driver retries; a killed rosbridge respawns; SIGINT (`systemctl stop`) ends the launch
  and all nodes. The generated unit passes `systemd-analyze verify`.
- On husky-box (2026-12-17): `setup_gps.sh` installed and enabled `husky-gps.service`; after
  `sudo reboot` the service is `active` by itself, `/fix` publishes at 1.000 Hz (`ros2 topic hz`,
  indoors, no fix) and the laptop dashboard on `ws://husky-box.local:9090` shows Link OK, `No fix`
  and both cameras. Hand-started driver/rosbridge left running from earlier tests made the service
  fail (`Address already in use`, many checksum errors): stop them first.
- Known log noise: about one `invalid checksum` / `can't decode byte` warning every 2 s from the
  driver even with a single reader on the port; `/fix` still arrives every second, so it is
  harmless. The dashboard's `/status` subscribe logs `No module named 'husky_msgs'` on this
  rosbridge (Husky ROS1 message, comes with the relay); also harmless.
- Not tested yet: a real fix outdoors, `start_session.sh minipc` on the laptop.
