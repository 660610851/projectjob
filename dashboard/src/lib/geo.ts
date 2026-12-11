/** Small geodesy and formatting helpers. All angles in degrees unless noted. */

export interface LatLon {
  lat: number;
  lon: number;
}

export const EARTH_RADIUS_M = 6_371_008.8;

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

/** Great-circle distance in metres (haversine). */
export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, 0 = north, clockwise, in [0, 360). */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const phi1 = toRad(a.lat);
  const phi2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return normalizeDeg(toDeg(Math.atan2(y, x)));
}

/** Point reached by travelling `dist` metres from `from` on `bearing` degrees. */
export function destination(from: LatLon, bearing: number, dist: number): LatLon {
  const delta = dist / EARTH_RADIUS_M;
  const theta = toRad(bearing);
  const phi1 = toRad(from.lat);
  const lambda1 = toRad(from.lon);
  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta),
  );
  const lambda2 =
    lambda1 +
    Math.atan2(Math.sin(theta) * Math.sin(delta) * Math.cos(phi1), Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2));
  return { lat: toDeg(phi2), lon: normalizeLon(toDeg(lambda2)) };
}

export function normalizeDeg(deg: number): number {
  const d = deg % 360;
  return d < 0 ? d + 360 : d;
}

function normalizeLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** Signed smallest difference target - current, in (-180, 180]. */
export function angleDiffDeg(current: number, target: number): number {
  let d = normalizeDeg(target - current);
  if (d > 180) d -= 360;
  return d;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** 8-point compass letter for a heading. */
export function compassPoint(deg: number): (typeof COMPASS)[number] {
  return COMPASS[Math.round(normalizeDeg(deg) / 45) % 8];
}

/**
 * Seconds to cover `dist` metres at `speed` m/s, or null when the robot is
 * (nearly) stationary and an ETA would be meaningless.
 */
export function etaSeconds(dist: number, speed: number, minSpeed = 0.05): number | null {
  if (!Number.isFinite(dist) || !Number.isFinite(speed) || speed < minSpeed) return null;
  return dist / speed;
}

/** "m:ss" for under an hour, "h:mm:ss" otherwise. */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Yaw (radians, ENU: 0 = east, counter-clockwise) to compass heading (0 = north, clockwise). */
export function enuYawToHeading(yawRad: number): number {
  return normalizeDeg(90 - toDeg(yawRad));
}

/** Yaw from a quaternion (rotation about Z). */
export function quaternionYaw(q: { x: number; y: number; z: number; w: number }): number {
  return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
}

/** Total length of a polyline in metres. */
export function pathLengthM(points: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceM(points[i - 1], points[i]);
  return total;
}
