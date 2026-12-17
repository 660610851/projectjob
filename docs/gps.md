# GPS (NEO-M8N) and live position on the dashboard

The u-blox NEO-M8N module is plugged into the mini PC by USB. ROS 2 package
`ros2_ws/src/husky_gps` runs the standard NMEA driver (`nmea_navsat_driver`, executable
`nmea_serial_driver`) and publishes the position on `/fix` (`sensor_msgs/msg/NavSatFix`, frame
`gps_link`), the topic the dashboard map reads (`dashboard/src/data/rosTopics.ts`).
`gps_dashboard.launch.py` also starts rosbridge (WebSocket, port 9090) and rosapi on the mini PC,
so the dashboard can show the GPS with the mini PC alone, Husky not connected.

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

## Today: mini PC alone (commands)

On the mini PC (SSH in as `husky`):

```bash
cd ~/projectjob && git pull
sudo bash minipc/setup_gps.sh            # once: apt packages, udev rule, dialout, ufw 9090
cd ~/projectjob/ros2_ws && colcon build --symlink-install && source install/setup.bash
ros2 launch husky_gps gps_dashboard.launch.py
```

Expect `Successfully connected to /dev/serial/by-id/... at 9600.` and
`Rosbridge WebSocket server started on port 9090`. Stop any rosbridge or `nmea_serial_driver`
you started by hand first (port 9090 / the serial port can only be used once). Other port:
`ros2 launch husky_gps gps_dashboard.launch.py port:=/dev/ttyUSB0`; GPS only, no rosbridge:
`ros2 launch husky_gps gps.launch.py`.

Check in a second SSH window:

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
| `start_session.sh minipc`: nothing answers on 9090 | Launch running on the mini PC? Laptop on the same hotspot? `sudo ufw status` on the mini PC (setup_gps.sh opens 9090 if ufw is active) |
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
- Not tested yet: `husky_gps` launch files and `setup_gps.sh` on husky-box, a real fix outdoors,
  `start_session.sh minipc` on the laptop.
