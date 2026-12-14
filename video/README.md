# Video (go2rtc)

The three USB webcams (front, left, right) are served by [go2rtc](https://github.com/AlexxIT/go2rtc)
as WebRTC streams named `front`, `left` and `right`. The dashboard plays them directly.
This works the same on the mini PC and on a laptop (for testing without the robot).

## Mini PC: start at boot (systemd)

On the mini PC, `setup_go2rtc.sh` does the steps below in one go and runs go2rtc as a service
(`go2rtc.service`) that starts at boot and restarts if it stops. Run it from the repo:

```bash
sudo bash video/setup_go2rtc.sh
```

It installs `v4l-utils`, `ffmpeg` and the Intel VA-API driver (Quick Sync), downloads go2rtc to `~/go2rtc`, copies the example config to
`~/go2rtc/go2rtc.yaml` only if there is none yet (an existing config is kept), adds the user to
`video` and `render`, opens ports 1984 and 8555 if `ufw` is active, and enables the service.
Safe to re-run; `sudo GO2RTC_UPDATE=1 bash video/setup_go2rtc.sh` updates go2rtc.

| To | Run |
|---|---|
| See the logs | `journalctl -u go2rtc -f` |
| Apply an edited `go2rtc.yaml` | `sudo systemctl restart go2rtc` |
| Stop / not start at boot | `sudo systemctl stop go2rtc` / `sudo systemctl disable go2rtc` |

Do not also start `./go2rtc_linux_amd64` by hand while the service runs: both want the same ports.

## Run on Ubuntu (by hand, or on a laptop)

1. Tools to list cameras and to capture/encode:

   ```bash
   sudo apt install -y v4l-utils ffmpeg
   ```

2. go2rtc is a single binary. Download the latest `go2rtc_linux_amd64` from the
   [releases page](https://github.com/AlexxIT/go2rtc/releases), then:

   ```bash
   chmod +x go2rtc_linux_amd64
   ```

3. Find your cameras. Each webcam shows two device nodes; use the first (`...-video-index0`):

   ```bash
   v4l2-ctl --list-devices
   ls -l /dev/v4l/by-id/ /dev/v4l/by-path/
   ```

   Unplug and replug one camera at a time to see which path is which, and note front, left, right.
   Pick the name kind per camera:

   - `/dev/v4l/by-id/...` names the camera itself (model + serial), so it follows the camera to any
     USB port or hub. Use it when every camera's by-id name is different (e.g. two different models).
   - `/dev/v4l/by-path/...` names the USB port (`usb-0:3` = mini PC port 3, `usb-0:3.2` = port 2 of
     a hub on port 3). Use it for identical cameras, whose by-id names clash (cheap webcams often
     share a factory serial); each camera must then stay in its port, so label the ports. Moving the
     cameras to a hub changes every by-path name.

   Check the camera offers MJPEG at 1280x720: `v4l2-ctl --list-formats-ext -d /dev/video0`.

4. Copy `go2rtc.example.yaml` to `go2rtc.yaml`, put your three paths in, and start it:

   ```bash
   ./go2rtc_linux_amd64 -config go2rtc.yaml
   ```

5. Open http://localhost:1984 : go2rtc's own page lists the streams; click one to check it plays.

Then point the dashboard at it (see `dashboard/README.md`): `.env.local` with
`VITE_GO2RTC_URL=http://localhost:1984` and, while the robot is mocked, `VITE_MOCK_VIDEO=true`.

## Notes

- Use MJPEG input: three raw YUYV 720p streams overflow a USB 2.0 controller.
- Spread the cameras over different USB ports (`lsusb -t` shows the controllers). Each mini PC
  port has its own 480 Mbit/s for USB 2.0 cameras; cameras behind one hub share 480 Mbit/s (a USB 3
  hub does not help USB 2.0 cameras). If a stream fails with `No space left on device` or
  `VIDIOC_STREAMON` in `journalctl -u go2rtc`, lower the size or frame rate, or move a camera to
  its own port. Use a powered hub.
- If a camera does not support 1280x720 MJPEG, use a mode it lists (e.g. 640x480).
- `#hardware=vaapi` encodes on Intel Quick Sync (in the example config). On the mini PC this took
  ffmpeg from about 73 % CPU per camera to under 10 %. It needs `intel-media-va-driver-non-free`
  (installed by `setup_go2rtc.sh`) and the user in group `render`. Check with
  `vainfo | grep -i h264` (`VAEntrypointEncSlice`) and
  `curl -s http://localhost:1984/api/ffmpeg/hardware` (`h264#hardware=vaapi` = `OK`). Remove it
  on a machine without an Intel GPU.
- Low-res `_lo` streams for the small views: uncomment them and set `VITE_GO2RTC_THUMB_SUFFIX=_lo`.
