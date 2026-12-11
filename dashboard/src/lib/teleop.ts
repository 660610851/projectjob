/**
 * Pure keyboard-teleop logic (no DOM, no timers) so it can be unit tested.
 * Contract with the robot: docs/teleop.md.
 */

export type DriveMode = 'auto' | 'manual';
export type DriveKey = 'forward' | 'reverse' | 'left' | 'right';

/** A velocity command: linear.x (m/s, + forward) and angular.z (rad/s, + turn left). */
export interface TwistCmd {
  linear: number;
  angular: number;
}

export const ZERO_TWIST: TwistCmd = { linear: 0, angular: 0 };

/** Dashboard-side speed limit range (the robot enforces its own, see docs/teleop.md). */
export const MAX_SPEED_MIN = 0.1;
export const MAX_SPEED_MAX = 1.0;
export const MAX_SPEED_STEP = 0.1;
export const MAX_SPEED_DEFAULT = 0.5;
/** Angular limit = linear limit x this (0.5 m/s -> 1.0 rad/s), capped at ANGULAR_CAP. */
export const ANGULAR_PER_LINEAR = 2;
export const ANGULAR_CAP = 1.5;
/** Without Shift the command is this fraction of the limit; Shift gives the full limit. */
export const NORMAL_FRACTION = 0.5;

export const TELEOP_RATE_MS = 50; // 20 Hz while a key is held
export const ZERO_BURST = 3; // zero twists sent on release
export const MODE_REPEAT_MS = 1000;

/**
 * Physical key (KeyboardEvent.code, layout independent: works with a Thai layout too)
 * to drive direction.
 */
const CODE_TO_KEY: Record<string, DriveKey> = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'reverse',
  ArrowDown: 'reverse',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
};

export function driveKeyFromCode(code: string): DriveKey | null {
  return CODE_TO_KEY[code] ?? null;
}

export function isShiftCode(code: string): boolean {
  return code === 'ShiftLeft' || code === 'ShiftRight';
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

export function clampMaxSpeed(v: number): number {
  if (!Number.isFinite(v)) return MAX_SPEED_DEFAULT;
  const stepped = Math.round(v / MAX_SPEED_STEP) * MAX_SPEED_STEP;
  return round3(Math.min(MAX_SPEED_MAX, Math.max(MAX_SPEED_MIN, stepped)));
}

/** Reads the saved slider value (localStorage string) or the default. */
export function parseSavedMaxSpeed(raw: string | null): number {
  if (raw === null || raw.trim() === '') return MAX_SPEED_DEFAULT;
  return clampMaxSpeed(Number(raw));
}

export function angularLimitFor(maxLinear: number): number {
  return round3(Math.min(ANGULAR_CAP, maxLinear * ANGULAR_PER_LINEAR));
}

/**
 * Held keys -> Twist. Opposite keys cancel on their axis. Without Shift the command is
 * NORMAL_FRACTION of the limit, with Shift the full limit. Never exceeds the limit.
 */
export function twistFromKeys(keys: ReadonlySet<DriveKey>, fast: boolean, maxLinear: number): TwistCmd {
  const max = clampMaxSpeed(maxLinear);
  const scale = fast ? 1 : NORMAL_FRACTION;
  const lin = (keys.has('forward') ? 1 : 0) - (keys.has('reverse') ? 1 : 0);
  const ang = (keys.has('left') ? 1 : 0) - (keys.has('right') ? 1 : 0);
  return {
    linear: round3(lin * max * scale) || 0,
    angular: round3(ang * angularLimitFor(max) * scale) || 0,
  };
}

export function isZeroTwist(t: TwistCmd): boolean {
  return t.linear === 0 && t.angular === 0;
}

/** Words for the held keys, e.g. "Forward + Left". Status is never colour only. */
export function describeKeys(keys: ReadonlySet<DriveKey>): string {
  const lin = keys.has('forward') && !keys.has('reverse') ? 'Forward' : keys.has('reverse') && !keys.has('forward') ? 'Reverse' : '';
  const ang = keys.has('left') && !keys.has('right') ? 'Left' : keys.has('right') && !keys.has('left') ? 'Right' : '';
  const parts = [lin, ang].filter(Boolean);
  if (parts.length > 0) return parts.join(' + ');
  return keys.size > 0 ? 'Keys cancel out' : 'No key held';
}

/* ---------- /teleop/state from the robot ---------- */

export type TeleopLock = 'none' | 'stop' | 'link' | 'estop';
export type TeleopLimit = 'none' | 'speed_limit' | 'accel' | 'timeout' | 'mode' | 'lock' | 'rearm';

export interface TeleopState {
  mode: DriveMode | 'unknown';
  active: boolean;
  limitedBy: TeleopLimit;
  maxLinear: number | null;
  maxAngular: number | null;
  lock: TeleopLock;
  /** Robot limiter output, null if not reported. */
  linear: number | null;
  angular: number | null;
}

const LOCKS: TeleopLock[] = ['none', 'stop', 'link', 'estop'];
const LIMITS: TeleopLimit[] = ['none', 'speed_limit', 'accel', 'timeout', 'mode', 'lock', 'rearm'];

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Parses the /teleop/state JSON string. Returns null if it is not an object. */
export function parseTeleopState(text: string): TeleopState | null {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const o = d as Record<string, unknown>;
  return {
    mode: o.mode === 'auto' || o.mode === 'manual' ? o.mode : 'unknown',
    active: o.active === true,
    limitedBy: LIMITS.includes(o.limited_by as TeleopLimit) ? (o.limited_by as TeleopLimit) : 'none',
    maxLinear: finite(o.max_linear),
    maxAngular: finite(o.max_angular),
    lock: LOCKS.includes(o.lock as TeleopLock) ? (o.lock as TeleopLock) : 'none',
    linear: finite(o.linear),
    angular: finite(o.angular),
  };
}

export const LIMIT_TEXT: Record<TeleopLimit, string> = {
  none: 'none',
  speed_limit: 'robot speed limit',
  accel: 'accelerating',
  timeout: 'command timeout',
  mode: 'not in Manual',
  lock: 'lock engaged',
  rearm: 'release keys',
};

export const LOCK_TEXT: Record<TeleopLock, string> = {
  none: 'none',
  stop: 'STOP latched',
  link: 'link lost',
  estop: 'e-stop',
};

/* ---------- Segmented controls (radiogroup keyboard model) ---------- */

/**
 * Index selected by a key in a radiogroup of `count` options, or null if the key is not
 * handled. Arrows wrap; Home/End jump to the ends.
 */
export function radioKeyIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
