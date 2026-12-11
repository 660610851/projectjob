/**
 * Runtime configuration, read from Vite env variables (see .env.example).
 * Values are baked in at build time.
 */

export type SourceKind = 'mock' | 'ros';

function str(value: string | undefined, fallback: string): string {
  return value && value.trim() !== '' ? value.trim() : fallback;
}

const env = import.meta.env;

export const config = {
  source: (str(env.VITE_SOURCE, 'mock') === 'ros' ? 'ros' : 'mock') as SourceKind,
  rosbridgeUrl: str(env.VITE_ROSBRIDGE_URL, 'ws://husky-box:9090'),
  go2rtcUrl: str(env.VITE_GO2RTC_URL, 'http://husky-box:1984').replace(/\/+$/, ''),
  go2rtcStream: str(env.VITE_GO2RTC_STREAM, 'camera'),
  /** Optional WHEP endpoint; when set it is used instead of go2rtc's /api/webrtc. */
  whepUrl: str(env.VITE_WHEP_URL, ''),
  robotName: 'Husky A200',
  /** Mock robot start position (Chiang Mai). */
  home: { lat: 18.7964, lon: 98.9531 },
  /** No telemetry for longer than this means the link is lost. */
  linkTimeoutMs: 3000,
} as const;

/** URL the VideoPlayer POSTs its SDP offer to. */
export function videoSignalUrl(): string {
  if (config.whepUrl) return config.whepUrl;
  return `${config.go2rtcUrl}/api/webrtc?src=${encodeURIComponent(config.go2rtcStream)}`;
}
