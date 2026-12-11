/**
 * Simulated robot so the dashboard runs with no hardware. Drives along the mission
 * waypoints at about 0.8 m/s with a limited turn rate, drains the battery, adds a little
 * GPS noise and wanders the link latency. In Manual mode it mirrors the robot-side
 * teleop limiter from docs/teleop.md (speed limits, accel/decel ramps, 0.5 s command
 * timeout, latched STOP, re-arm) with unicycle kinematics, so the operator can drive it with
 * the keyboard. `step()` is public so tests can drive it without timers.
 */

import { config } from '../config';
import { angleDiffDeg, bearingDeg, destination, distanceM, normalizeDeg, type LatLon } from '../lib/geo';
import {
  isZeroTwist,
  ZERO_TWIST,
  type DriveMode,
  type TeleopLimit,
  type TeleopLock,
  type TeleopState,
  type TwistCmd,
} from '../lib/teleop';
import {
  Emitter,
  emptyTelemetry,
  type ConnectionState,
  type MissionState,
  type MissionWaypoint,
  type RobotSource,
  type Telemetry,
} from './RobotSource';

export interface MockOptions {
  /** Random number generator in [0, 1); inject a seeded one for tests. */
  random?: () => number;
  /** Clock in ms; injectable for tests. */
  now?: () => number;
  start?: LatLon;
  startHeadingDeg?: number;
}

export const MOCK_CRUISE_MPS = 0.8;
const ACCEL_MPS2 = 0.6;
const TURN_RATE_DPS = 60;
const ARRIVE_RADIUS_M = 1.0;
const GPS_NOISE_SD_M = 0.3;
const STEP_S = 0.1;
const EMIT_EVERY_STEPS = 2; // 5 Hz telemetry

/** Robot-side teleop limiter defaults (docs/teleop.md, config/teleop_safety.yaml). */
export const MOCK_TELEOP = {
  maxLinear: 0.5,
  maxAngular: 1.0,
  accelLinear: 0.5,
  decelLinear: 1.0,
  accelAngular: 1.5,
  decelAngular: 3.0,
  cmdTimeoutS: 0.5,
  rearmGapS: 0.5,
} as const;

/** Moves `v` toward `target` by at most accel*dt (speeding up) or decel*dt (slowing down). */
function ramp(v: number, target: number, accel: number, decel: number, dt: number): number {
  const slowing = Math.abs(target) < Math.abs(v) || Math.sign(target) !== Math.sign(v);
  const maxStep = (slowing ? decel : accel) * dt;
  const d = target - v;
  return Math.abs(d) <= maxStep ? target : v + Math.sign(d) * maxStep;
}

/** Small deterministic PRNG (mulberry32) for repeatable simulations. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class MockSource implements RobotSource {
  readonly kind = 'mock' as const;
  readonly label = 'Mock';

  private telemetryEvents = new Emitter<[Telemetry]>();
  private connectionEvents = new Emitter<[ConnectionState, string?]>();
  private random: () => number;
  private now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stepCount = 0;
  private silentUntil = 0;

  // Simulated "true" robot state
  private pos: LatLon;
  private heading: number;
  private speed = 0;
  private battery = 82;
  private latency = 60;
  private latencySpikeS = 0;
  private signal = -88;
  private cpu = 30;
  private cpuTemp = 55;
  private upload = 4.2;

  // Mission
  private waypoints: MissionWaypoint[] = [];
  private state: MissionState = 'idle';
  private activeIndex: number | null = null;
  private distance = 0;

  // Teleop (robot-side limiter mirror)
  private mode: DriveMode = 'auto';
  private lock: TeleopLock = 'none';
  /** False after a lock is released / Manual entered: drive commands ignored until a zero or a gap. */
  private armed = true;
  private teleopCmd: TwistCmd = ZERO_TWIST;
  private teleopCmdAt = -Infinity;
  private teleopLin = 0;
  private teleopAng = 0;
  private limitedBy: TeleopLimit = 'none';

  constructor(opts: MockOptions = {}) {
    this.random = opts.random ?? Math.random;
    this.now = opts.now ?? (() => Date.now());
    this.pos = opts.start ?? { ...config.home };
    this.heading = opts.startHeadingDeg ?? 30;
  }

  connect(): void {
    if (this.timer) return;
    this.connectionEvents.emit('connected');
    this.emit();
    this.timer = setInterval(() => {
      this.step(STEP_S);
      if (++this.stepCount % EMIT_EVERY_STEPS === 0) this.emit();
    }, STEP_S * 1000);
  }

  disconnect(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.connectionEvents.emit('disconnected');
  }

  onTelemetry(cb: (t: Telemetry) => void) {
    return this.telemetryEvents.on(cb);
  }

  onConnection(cb: (state: ConnectionState, detail?: string) => void) {
    return this.connectionEvents.on(cb);
  }

  startMission(waypoints: MissionWaypoint[]): void {
    if (waypoints.length === 0) return;
    this.waypoints = waypoints.map((w) => ({ ...w }));
    this.activeIndex = 0;
    this.distance = 0;
    this.state = 'running';
    this.releaseStopLock();
    this.emit();
  }

  pause(): void {
    if (this.state === 'running') this.state = 'paused';
    this.emit();
  }

  resume(): void {
    if (this.state === 'paused' && this.mode === 'auto') this.state = 'running';
    this.releaseStopLock();
    this.emit();
  }

  stop(): void {
    // A real STOP: speed goes to zero at once, mission is abandoned, stop lock latches.
    this.speed = 0;
    this.teleopLin = 0;
    this.teleopAng = 0;
    this.lock = 'stop';
    if (this.state === 'running' || this.state === 'paused') this.state = 'stopped';
    this.emit();
  }

  setMode(mode: DriveMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    // Like the robot-side mission node: Manual pauses the mission; Auto never resumes it.
    if (mode === 'manual' && this.state === 'running') this.state = 'paused';
    // A real mode change clears a latched STOP; entering Manual needs a re-arm.
    this.releaseStopLock();
    if (mode === 'manual') this.armed = false;
    this.emit();
  }

  sendTeleop(cmd: TwistCmd): void {
    // While the simulated link is down, commands do not arrive.
    if (this.now() < this.silentUntil) return;
    this.teleopCmd = { linear: cmd.linear, angular: cmd.angular };
    const gap = (this.now() - this.teleopCmdAt) / 1000;
    this.teleopCmdAt = this.now();
    if (!this.armed && (isZeroTwist(cmd) || gap >= MOCK_TELEOP.rearmGapS)) this.armed = true;
  }

  clearStop(): void {
    this.releaseStopLock();
    this.emit();
  }

  private releaseStopLock(): void {
    if (this.lock === 'stop') {
      this.lock = 'none';
      this.armed = false;
    }
  }

  resetMission(): void {
    if (this.state === 'running' || this.state === 'paused') return;
    this.state = 'idle';
    this.activeIndex = null;
    this.waypoints = [];
    this.distance = 0;
    this.emit();
  }

  /** Stop sending telemetry for `ms` to exercise the link-lost UI. */
  simulateLinkDrop(ms: number): void {
    this.silentUntil = this.now() + ms;
  }

  /** Advance the simulation by `dt` seconds. */
  step(dt: number): void {
    this.stepLinkLock();
    this.stepTeleop(dt);
    if (this.mode === 'manual' || this.teleopLin !== 0 || this.teleopAng !== 0) this.stepTeleopMotion(dt);
    else this.stepMotion(dt);
    this.stepVitals(dt);
  }

  /** Robot-side link watchdog: no heartbeat while the simulated link is down. */
  private stepLinkLock(): void {
    const down = this.now() < this.silentUntil;
    if (down && this.lock === 'none') this.lock = 'link';
    else if (!down && this.lock === 'link') {
      this.lock = 'none';
      this.armed = false;
    }
  }

  /** Mirror of teleop_limiter: gates, clamps and ramps the last command. */
  private stepTeleop(dt: number): void {
    const T = MOCK_TELEOP;
    const fresh = (this.now() - this.teleopCmdAt) / 1000 < T.cmdTimeoutS;
    const req = fresh ? this.teleopCmd : ZERO_TWIST;
    let target: TwistCmd = ZERO_TWIST;
    let reason: TeleopLimit = 'none';

    if (this.lock !== 'none') {
      reason = 'lock';
      this.teleopLin = 0;
      this.teleopAng = 0;
    } else if (this.mode !== 'manual') {
      if (!isZeroTwist(req)) reason = 'mode';
    } else if (!this.armed) {
      if (!isZeroTwist(req)) reason = 'rearm';
    } else if (!fresh) {
      if (this.teleopLin !== 0 || this.teleopAng !== 0) reason = 'timeout';
    } else {
      target = {
        linear: clamp(req.linear, -T.maxLinear, T.maxLinear),
        angular: clamp(req.angular, -T.maxAngular, T.maxAngular),
      };
      if (target.linear !== req.linear || target.angular !== req.angular) reason = 'speed_limit';
    }

    this.teleopLin = ramp(this.teleopLin, target.linear, T.accelLinear, T.decelLinear, dt);
    this.teleopAng = ramp(this.teleopAng, target.angular, T.accelAngular, T.decelAngular, dt);
    if (reason === 'none' && (this.teleopLin !== target.linear || this.teleopAng !== target.angular)) reason = 'accel';
    this.limitedBy = reason;
  }

  /** Unicycle kinematics. angular.z > 0 turns left (counter-clockwise), compass heading decreases. */
  private stepTeleopMotion(dt: number): void {
    const degPerRad = 180 / Math.PI;
    this.heading = normalizeDeg(this.heading - this.teleopAng * degPerRad * dt);
    const d = this.teleopLin * dt;
    if (d !== 0) this.pos = destination(this.pos, d > 0 ? this.heading : this.heading + 180, Math.abs(d));
    this.speed = Math.abs(this.teleopLin);
  }

  teleopState(): TeleopState {
    const active =
      this.mode === 'manual' &&
      this.lock === 'none' &&
      (this.teleopLin !== 0 || this.teleopAng !== 0 || (this.now() - this.teleopCmdAt) / 1000 < MOCK_TELEOP.cmdTimeoutS);
    return {
      mode: this.mode,
      active,
      limitedBy: this.limitedBy,
      maxLinear: MOCK_TELEOP.maxLinear,
      maxAngular: MOCK_TELEOP.maxAngular,
      lock: this.lock,
      linear: this.teleopLin,
      angular: this.teleopAng,
    };
  }

  private stepMotion(dt: number): void {
    let targetSpeed = 0;
    if (this.state === 'running' && this.activeIndex !== null) {
      const target = this.waypoints[this.activeIndex];
      const dist = distanceM(this.pos, target);
      if (dist < ARRIVE_RADIUS_M) {
        this.activeIndex += 1;
        if (this.activeIndex >= this.waypoints.length) this.state = 'done';
      } else {
        const err = angleDiffDeg(this.heading, bearingDeg(this.pos, target));
        const maxTurn = TURN_RATE_DPS * dt;
        this.heading = normalizeDeg(this.heading + clamp(err, -maxTurn, maxTurn));
        // Slow down for sharp turns and on the final approach.
        const turnFactor = Math.abs(err) > 45 ? 0.25 : 1;
        targetSpeed = Math.min(MOCK_CRUISE_MPS * turnFactor, Math.max(0.3, dist * 0.5));
      }
    }
    const dv = clamp(targetSpeed - this.speed, -ACCEL_MPS2 * 2 * dt, ACCEL_MPS2 * dt);
    this.speed = Math.max(0, this.speed + dv);
    if (this.speed > 0) {
      const d = this.speed * dt;
      this.pos = destination(this.pos, this.heading, d);
      if (this.state === 'running' || this.state === 'paused' || this.state === 'done') this.distance += d;
    }
  }

  private stepVitals(dt: number): void {
    const r = this.random;
    this.battery = Math.max(0, this.battery - dt * (0.002 + 0.02 * this.speed));

    if (this.latencySpikeS > 0) {
      this.latencySpikeS -= dt;
    } else if (r() < 0.015 * dt) {
      this.latencySpikeS = 2 + r() * 3;
      this.latency = 250 + r() * 250;
    } else {
      this.latency = clamp(this.latency + (r() - 0.5) * 20 * dt * 5, 40, 140);
    }

    this.signal = clamp(this.signal + (r() - 0.5) * 2 * dt * 5, -104, -76);
    const cpuTarget = 28 + (this.speed > 0 ? 8 : 0);
    this.cpu = clamp(this.cpu + (cpuTarget - this.cpu) * dt * 0.5 + (r() - 0.5) * 6 * dt, 5, 100);
    this.cpuTemp += (52 + this.cpu * 0.15 - this.cpuTemp) * dt * 0.05;
    this.upload = clamp(this.upload + (r() - 0.5) * 0.8 * dt * 5, 2.5, 6.5);
  }

  private gauss(): number {
    // Box-Muller
    const u = 1 - this.random();
    const v = this.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Current snapshot as the UI would receive it (noisy GPS). */
  snapshot(): Telemetry {
    const noisy = destination(this.pos, this.random() * 360, Math.abs(this.gauss()) * GPS_NOISE_SD_M);
    return {
      ...emptyTelemetry(),
      receivedAt: this.now(),
      position: noisy,
      fix: 'gps',
      headingDeg: normalizeDeg(this.heading + this.gauss() * 0.5),
      speedMps: this.speed,
      batteryPct: this.battery,
      batteryV: 22 + this.battery * 0.055,
      cpuPct: this.cpu,
      cpuTempC: this.cpuTemp,
      uploadMbps: this.upload,
      signalDbm: this.signal,
      latencyMs: this.latency,
      mission: {
        state: this.state,
        activeIndex: this.activeIndex,
        total: this.waypoints.length,
        distanceM: this.distance,
      },
      teleop: this.teleopState(),
      teleopAt: this.now(),
    };
  }

  /** True position without noise (for tests). */
  truePosition(): LatLon {
    return { ...this.pos };
  }

  private emit(): void {
    if (this.now() < this.silentUntil) return;
    this.telemetryEvents.emit(this.snapshot());
  }
}
