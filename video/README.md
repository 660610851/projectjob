# Video (go2rtc)

The three USB webcams (front, left, right) are served by [go2rtc](https://github.com/AlexxIT/go2rtc)
as WebRTC streams named `front`, `left` and `right`. The dashboard plays them directly.
This works the same on the mini PC and on a laptop (for testing without the robot).

## Run on Ubuntu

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
   ls -l /dev/v4l/by-path/
   ```

   Unplug and replug one camera at a time to see which path is which, and note front, left, right.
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
- Spread the cameras over different USB ports (`lsusb -t` shows the controllers).
- If a camera does not support 1280x720 MJPEG, use a mode it lists (e.g. 640x480).
- On the mini PC add `#hardware=vaapi` to each stream to encode on Intel Quick Sync.
- Low-res `_lo` streams for the small views: uncomment them and set `VITE_GO2RTC_THUMB_SUFFIX=_lo`.
