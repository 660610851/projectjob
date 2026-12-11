/** The contract between the UI and wherever robot data comes from. */

import type { LatLon } from '../lib/geo';
import type { SourceKind } from '../config';
import type { DriveMode, TeleopState, TwistCmd } from '../lib/teleop';

export type MissionState = 'idle' | 'running' | 'paused' | 'stopped' | 'done';

export interface MissionStatus {
  state: MissionState;
  /** Index of the waypoint being driven to (== total when done), null if no mission. */
  activeIndex: number | null;
  total: number;
  /** Distance driven since the mission started, metres. */
  distanceM: number;
}

export type GpsFix = 'none' | 'gps' | 'dgps' | 'rtk';

/** Latest known robot state. Fields are null until the source has a value. */
export interface Telemetry {
  /** Local time (ms) the newest message arrived. */
  receivedAt: number;
  position: LatLon | null;
  fix: GpsFix;
  /** Compass heading, 0 = north, clockwise. */
  headingDeg: number | null;
  speedMps: number | null;
  batteryPct: number | null;
  batteryV: number | null;
  cpuPct: number | null;
  cpuTempC: number | null;
  uploadMbps: number | null;
  /** Cellular RSRP in dBm. */
  signalDbm: number | null;
  /** Round trip to the robot, ms. */
  latencyMs: number | null;
  mission: MissionStatus;
  /** What the robot's teleop limiter accepts (/teleop/state), null until reported. */
  teleop: TeleopState | null;
  /** Local time (ms) `teleop` was last received; 0 if never. */
  teleopAt: number;
}

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export interface MissionWaypoint extends LatLon {
  name: string;
}

export type Unsubscribe = () => void;

export interface RobotSource {
  readonly kind: SourceKind;
  /** Short human-readable description, e.g. "Mock" or "ROS ws://husky-box:9090". */
  readonly label: string;

  connect(): void;
  disconnect(): void;

  onTelemetry(cb: (t: Telemetry) => void): Unsubscribe;
  onConnection(cb: (state: ConnectionState, detail?: string) => void): Unsubscribe;

  startMission(waypoints: MissionWaypoint[]): void;
  pause(): void;
  resume(): void;
  /** Must act immediately: no confirmation, no awaiting. */
  stop(): void;
  /** Forget mission progress (after the plan was edited). */
  resetMission(): void;

  /** Auto (mission) or Manual (keyboard). Sources re-send it every second. */
  setMode(mode: DriveMode): void;
  /**
   * One teleop velocity command. The caller sends at 20 Hz while a key is held and
   * three zero commands on release. Ignored unless the mode is Manual.
   */
  sendTeleop(cmd: TwistCmd): void;
  /** Clear a latched STOP on the robot (/dashboard/resume). */
  clearStop(): void;
}

export const emptyMission: MissionStatus = { state: 'idle', activeIndex: null, total: 0, distanceM: 0 };

export function emptyTelemetry(): Telemetry {
  return {
    receivedAt: 0,
    position: null,
    fix: 'none',
    headingDeg: null,
    speedMps: null,
    batteryPct: null,
    batteryV: null,
    cpuPct: null,
    cpuTempC: null,
    uploadMbps: null,
    signalDbm: null,
    latencyMs: null,
    mission: emptyMission,
    teleop: null,
    teleopAt: 0,
  };
}

/** Simple typed listener set shared by the implementations. */
export class Emitter<Args extends unknown[]> {
  private listeners = new Set<(...args: Args) => void>();

  on(cb: (...args: Args) => void): Unsubscribe {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  emit(...args: Args): void {
    for (const cb of this.listeners) cb(...args);
  }
}
