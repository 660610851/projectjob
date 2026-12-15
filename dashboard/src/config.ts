/**
 * Runtime configuration, read from Vite env variables (see .env.example).
 * Values are baked in at build time.
 */

export type SourceKind = 'mock' | 'ros';

function str(value: string | undefined, fallback: string): string {
  return value && value.trim() !== '' ? value.trim() : fallback;
}

const env = import.meta.env;

export interface Camera {
  /** go2rtc stream name. */
  stream: string;
  /** Label shown on the view. */
  label: string;
}

/** Parses "front:Front,rear:Rear" into cameras; a missing label repeats the stream name. */
export function parseCameras(spec: string): Camera[] {
  const cams = spec
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf(':');
      const stream = (i < 0 ? part : part.slice(0, i)).trim();
      const label = (i < 0 ? '' : part.slice(i + 1)).trim();
      return { stream, label: label || stream };
    })
    .filter((c) => c.stream !== '');
  return cams.length > 0 ? cams : [{ stream: 'camera', label: 'Camera' }];
}

/**
 * ROS message/service type name for the rosbridge in use. The dashboard names types the ROS 2 way
 * ("sensor_msgs/msg/NavSatFix"); a ROS1 rosbridge (e.g. the Husky's own, for a quick test) wants
 * "sensor_msgs/NavSatFix", and rosapi's services live in package "rosapi" instead of "rosapi_msgs".
 */
export function rosTypeName(type: string, rosVersion: 1 | 2): string {
  if (rosVersion === 2) return type;
  return type.replace(/^rosapi_msgs\//, 'rosapi/').replace(/\/(msg|srv|action)\//, '/');
}

export const config = {
  source: (str(env.VITE_SOURCE, 'mock') === 'ros' ? 'ros' : 'mock') as SourceKind,
  rosbridgeUrl: str(env.VITE_ROSBRIDGE_URL, 'ws://husky-box:9090'),
  /** 2 = rosbridge on the mini PC (ROS 2 Jazzy, the normal setup); 1 = a ROS1 Noetic rosbridge. */
  rosVersion: (str(env.VITE_ROS_VERSION, '2') === '1' ? 1 : 2) as 1 | 2,
  go2rtcUrl: str(env.VITE_GO2RTC_URL, 'http://husky-box:1984').replace(/\/+$/, ''),
  /** Cameras shown in the video panel, in order. The first is the large view at start. */
  cameras: parseCameras(str(env.VITE_CAMERAS, 'front:Front,left:Left,right:Right')),
  /**
   * Optional suffix for a low-resolution go2rtc stream used by the small views,
   * e.g. "_lo" plays "front_lo" in a thumbnail. Empty: thumbnails use the full stream.
   */
  thumbSuffix: str(env.VITE_GO2RTC_THUMB_SUFFIX, ''),
  /** Show real go2rtc cameras even with the mock robot (for testing cameras without the robot). */
  mockVideo: str(env.VITE_MOCK_VIDEO, 'false') === 'true',
  /** Optional WHEP URL template with {stream}; when set it is used instead of go2rtc's /api/webrtc. */
  whepUrl: str(env.VITE_WHEP_URL, ''),
  robotName: 'Husky A200',
  /** Mock robot start position (Chiang Mai). */
  home: { lat: 18.7964, lon: 98.9531 },
  /** No telemetry for longer than this means the link is lost. */
  linkTimeoutMs: 3000,
} as const;

/** URL the VideoPlayer POSTs its SDP offer to for one go2rtc stream. */
export function videoSignalUrl(stream: string): string {
  if (config.whepUrl) return config.whepUrl.split('{stream}').join(encodeURIComponent(stream));
  return `${config.go2rtcUrl}/api/webrtc?src=${encodeURIComponent(stream)}`;
}
