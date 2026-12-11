/**
 * Simulated robot so the dashboard runs with no hardware. Drives along the mission
 * waypoints at about 0.8 m/s with a limited turn rate, drains the battery, adds a little
 * GPS noise and wanders the link latency. `step()` is public so tests can drive it
 * without timers.
 */

import { config } from '../config';
import { angleDiffDeg, bearingDeg, destination, distanceM, normalizeDeg, type LatLon } from '../lib/geo';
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
    this.emit();
  }

  pause(): void {
    if (this.state === 'running') this.state = 'paused';
    this.emit();
  }

  resume(): void {
    if (this.state === 'paused') this.state = 'running';
    this.emit();
  }

  stop(): void {
    // A real STOP: speed goes to zero at once, mission is abandoned.
    this.speed = 0;
    if (this.state === 'running' || this.state === 'paused') this.state = 'stopped';
    this.emit();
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
    this.stepMotion(dt);
    this.stepVitals(dt);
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
