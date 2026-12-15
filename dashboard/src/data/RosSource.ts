/**
 * Real robot over rosbridge (roslibjs WebSocket). Topic names and types live in
 * rosTopics.ts. Untested against hardware: see the TODOs there and in the README.
 * roslib is loaded on demand so the mock build does not ship it in the main chunk.
 */

type RosLib = typeof import('roslib');

import type { Action, Ros, Topic } from 'roslib';
import { rosTypeName } from '../config';
import { enuYawToHeading, quaternionYaw } from '../lib/geo';
import { parseTeleopState, type DriveMode, type TwistCmd } from '../lib/teleop';
import { missionMode, rosTopics } from './rosTopics';
import {
  Emitter,
  emptyTelemetry,
  type ConnectionState,
  type GpsFix,
  type MissionState,
  type MissionWaypoint,
  type RobotSource,
  type Telemetry,
} from './RobotSource';

// Minimal message shapes (only the fields we read).
interface NavSatFix {
  latitude: number;
  longitude: number;
  status: { status: number; service: number };
}
interface Odometry {
  pose: { pose: { orientation: { x: number; y: number; z: number; w: number } } };
  twist: { twist: { linear: { x: number; y: number } } };
}
interface HuskyStatus {
  battery_voltage?: number;
}
interface StringMsg {
  data: string;
}

const RECONNECT_MS = 2000;
const STOP_REPEATS = 3;
const zeroTwist = { linear: { x: 0, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } };

/**
 * Rough state of charge from pack voltage for the Husky's 24 V pack.
 * TODO: replace with a proper curve for the actual battery chemistry.
 */
export function batteryPctFromVoltage(v: number): number {
  const empty = 22.0;
  const full = 27.6;
  return Math.min(100, Math.max(0, ((v - empty) / (full - empty)) * 100));
}

function fixFromStatus(status: number, service: number): GpsFix {
  // sensor_msgs/NavSatStatus: -1 no fix, 0 fix, 1 SBAS, 2 GBAS (used by RTK drivers)
  if (status < 0) return 'none';
  if (status === 2) return 'rtk';
  if (status === 1) return 'dgps';
  return service >= 0 ? 'gps' : 'none';
}

const MISSION_STATES: MissionState[] = ['idle', 'running', 'paused', 'stopped', 'done'];

export class RosSource implements RobotSource {
  readonly kind = 'ros' as const;
  readonly label: string;

  private telemetryEvents = new Emitter<[Telemetry]>();
  private connectionEvents = new Emitter<[ConnectionState, string?]>();
  private lib: RosLib | null = null;
  private ros: Ros | null = null;
  private topics: Topic<unknown>[] = [];
  private timers: ReturnType<typeof setInterval>[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wanted = false;
  private t: Telemetry = emptyTelemetry();

  private missionCmd: Topic<StringMsg> | null = null;
  private cmdVel: Topic<typeof zeroTwist> | null = null;
  private stopTopic: Topic<Record<string, never>> | null = null;
  private resumeTopic: Topic<Record<string, never>> | null = null;
  private modeTopic: Topic<StringMsg> | null = null;
  private teleopTopic: Topic<typeof zeroTwist> | null = null;
  private mode: DriveMode = 'auto';
  private nav2: Action<unknown, unknown, unknown> | null = null;
  private nav2GoalId: string | undefined;
  private lastMission: MissionWaypoint[] = [];

  constructor(
    private readonly url: string,
    /** 1 = ROS1 Noetic rosbridge (type names without /msg/), 2 = ROS 2 rosbridge. */
    private readonly rosVersion: 1 | 2 = 2,
  ) {
    this.label = rosVersion === 1 ? `ROS1 ${url}` : `ROS ${url}`;
  }

  connect(): void {
    this.wanted = true;
    this.open();
  }

  disconnect(): void {
    this.wanted = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.teardown();
    this.connectionEvents.emit('disconnected');
  }

  onTelemetry(cb: (t: Telemetry) => void) {
    return this.telemetryEvents.on(cb);
  }

  onConnection(cb: (state: ConnectionState, detail?: string) => void) {
    return this.connectionEvents.on(cb);
  }

  private open(): void {
    this.teardown();
    this.connectionEvents.emit('connecting', this.url);
    if (!this.lib) {
      import('roslib')
        .then((lib) => {
          this.lib = lib;
          if (this.wanted) this.open();
        })
        .catch(() => this.connectionEvents.emit('disconnected', 'Could not load roslib'));
      return;
    }
    const lib = this.lib;
    const ros = new lib.Ros({});
    this.ros = ros;
    ros.on('connection', () => {
      this.connectionEvents.emit('connected', this.url);
      this.setup(lib, ros);
    });
    ros.on('error', () => {
      this.connectionEvents.emit('disconnected', `Cannot reach rosbridge at ${this.url}`);
    });
    ros.on('close', () => {
      this.connectionEvents.emit('disconnected', `Connection to ${this.url} closed`);
      this.teardown();
      if (this.wanted) this.reconnectTimer = setTimeout(() => this.open(), RECONNECT_MS);
    });
    ros.connect(this.url).catch(() => {
      /* reported through the 'error'/'close' events */
    });
  }

  private teardown(): void {
    for (const id of this.timers) clearInterval(id);
    this.timers = [];
    for (const topic of this.topics) {
      try {
        topic.unsubscribe();
        topic.unadvertise();
      } catch {
        /* socket may already be gone */
      }
    }
    this.topics = [];
    this.missionCmd = null;
    this.cmdVel = null;
    this.stopTopic = null;
    this.resumeTopic = null;
    this.modeTopic = null;
    this.teleopTopic = null;
    this.nav2 = null;
    if (this.ros) {
      this.ros.removeAllListeners();
      try {
        this.ros.close();
      } catch {
        /* already closed */
      }
    }
    this.ros = null;
  }

  private topic<T>(ros: Ros, def: { name: string; type: string }, throttleMs = 0): Topic<T> {
    const topic = new this.lib!.Topic<T>({ ros, name: def.name, messageType: rosTypeName(def.type, this.rosVersion), throttle_rate: throttleMs });
    this.topics.push(topic as Topic<unknown>);
    return topic;
  }

  private update(patch: Partial<Telemetry>): void {
    this.t = { ...this.t, ...patch, receivedAt: Date.now() };
    this.telemetryEvents.emit(this.t);
  }

  private setup(lib: RosLib, ros: Ros): void {
    this.topic<NavSatFix>(ros, rosTopics.fix, 200).subscribe((m) => {
      if (!Number.isFinite(m.latitude) || !Number.isFinite(m.longitude)) return;
      this.update({
        position: { lat: m.latitude, lon: m.longitude },
        fix: fixFromStatus(m.status.status, m.status.service),
      });
    });

    // TODO: heading from odometry assumes the EKF yaw is ENU and aligned to true north
    // (navsat_transform with correct magnetic declination). Verify on the robot.
    this.topic<Odometry>(ros, rosTopics.odometry, 200).subscribe((m) => {
      const v = m.twist.twist.linear;
      this.update({
        speedMps: Math.hypot(v.x, v.y),
        headingDeg: enuYawToHeading(quaternionYaw(m.pose.pose.orientation)),
      });
    });

    this.topic<HuskyStatus>(ros, rosTopics.huskyStatus, 1000).subscribe((m) => {
      if (typeof m.battery_voltage !== 'number') return;
      this.update({ batteryV: m.battery_voltage, batteryPct: batteryPctFromVoltage(m.battery_voltage) });
    });

    this.topic<StringMsg>(ros, rosTopics.system, 1000).subscribe((m) => {
      const d = safeJson(m.data);
      this.update({
        cpuPct: num(d.cpu_pct),
        cpuTempC: num(d.cpu_temp_c),
        uploadMbps: num(d.upload_mbps),
        signalDbm: num(d.signal_dbm),
      });
    });

    this.topic<StringMsg>(ros, rosTopics.missionState).subscribe((m) => {
      const d = safeJson(m.data);
      const state = MISSION_STATES.includes(d.state as MissionState) ? (d.state as MissionState) : 'idle';
      this.update({
        mission: {
          state,
          activeIndex: num(d.active_index),
          total: num(d.total) ?? 0,
          distanceM: num(d.distance_m) ?? 0,
        },
      });
    });

    this.missionCmd = this.topic<StringMsg>(ros, rosTopics.missionCmd);
    this.missionCmd.advertise();
    this.cmdVel = this.topic<typeof zeroTwist>(ros, rosTopics.cmdVel);
    this.cmdVel.advertise();
    this.stopTopic = this.topic<Record<string, never>>(ros, rosTopics.stop);
    this.stopTopic.advertise();
    this.resumeTopic = this.topic<Record<string, never>>(ros, rosTopics.resume);
    this.resumeTopic.advertise();
    this.teleopTopic = this.topic<typeof zeroTwist>(ros, rosTopics.teleopCmdVel);
    this.teleopTopic.advertise();

    // Mode: sent now and every second (the robot treats a silent mode as unknown after 3 s).
    this.modeTopic = this.topic<StringMsg>(ros, rosTopics.mode);
    this.modeTopic.advertise();
    this.publishMode();
    this.timers.push(setInterval(() => this.publishMode(), rosTopics.mode.periodMs));

    this.topic<StringMsg>(ros, rosTopics.teleopState).subscribe((m) => {
      const teleop = parseTeleopState(m.data);
      if (teleop) this.update({ teleop, teleopAt: Date.now() });
    });

    const heartbeat = this.topic<Record<string, never>>(ros, rosTopics.heartbeat);
    heartbeat.advertise();
    this.timers.push(setInterval(() => heartbeat.publish({}), rosTopics.heartbeat.periodMs));

    // Latency: round trip of a cheap rosapi service call.
    const getTime = new lib.Service<Record<string, never>, unknown>({
      ros,
      name: rosTopics.getTime.name,
      serviceType: rosTypeName(rosTopics.getTime.type, this.rosVersion),
    });
    this.timers.push(
      setInterval(() => {
        const sent = performance.now();
        getTime.callService(
          {},
          () => this.update({ latencyMs: performance.now() - sent }),
          () => undefined,
        );
      }, rosTopics.getTime.periodMs),
    );

    if (missionMode === 'nav2_action') {
      this.nav2 = new lib.Action({
        ros,
        name: rosTopics.followGpsWaypoints.name,
        actionType: rosTopics.followGpsWaypoints.type,
      });
    }
  }

  private sendCmd(payload: Record<string, unknown>): void {
    this.missionCmd?.publish({ data: JSON.stringify(payload) });
  }

  private sendNav2(waypoints: MissionWaypoint[]): void {
    if (!this.nav2) return;
    // nav2_msgs/action/FollowGPSWaypoints goal: geographic_msgs/GeoPose[] gps_poses
    const goal = {
      number_of_loops: 0,
      goal_index: 0,
      gps_poses: waypoints.map((w) => ({
        position: { latitude: w.lat, longitude: w.lon, altitude: 0 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
      })),
    };
    this.nav2GoalId = this.nav2.sendGoal(goal, () => undefined);
  }

  startMission(waypoints: MissionWaypoint[]): void {
    this.lastMission = waypoints;
    if (missionMode === 'nav2_action') this.sendNav2(waypoints);
    else this.sendCmd({ cmd: 'start', waypoints });
  }

  pause(): void {
    if (missionMode === 'nav2_action') {
      // Nav2 has no pause: cancel and keep the plan for Resume.
      if (this.nav2 && this.nav2GoalId) this.nav2.cancelGoal(this.nav2GoalId);
    } else this.sendCmd({ cmd: 'pause' });
  }

  resume(): void {
    if (missionMode === 'nav2_action') {
      // TODO: resend only the remaining waypoints once mission_state reports progress.
      const from = this.t.mission.activeIndex ?? 0;
      this.sendNav2(this.lastMission.slice(from));
    } else this.sendCmd({ cmd: 'resume' });
  }

  stop(): void {
    // /dashboard/stop latches the robot's stop lock: this is what halts the wheels.
    this.stopTopic?.publish({});
    // Legacy zero /cmd_vel (no longer wired to the Husky, harmless; see docs/teleop.md).
    for (let i = 0; i < STOP_REPEATS; i++) this.cmdVel?.publish(zeroTwist);
    this.sendCmd({ cmd: 'stop' });
    if (this.nav2 && this.nav2GoalId) this.nav2.cancelGoal(this.nav2GoalId);
  }

  resetMission(): void {
    this.sendCmd({ cmd: 'reset' });
  }

  setMode(mode: DriveMode): void {
    const changed = mode !== this.mode;
    this.mode = mode;
    if (changed) this.publishMode();
  }

  private publishMode(): void {
    this.modeTopic?.publish({ data: this.mode });
  }

  sendTeleop(cmd: TwistCmd): void {
    if (this.mode !== 'manual') return;
    this.teleopTopic?.publish({
      linear: { x: cmd.linear, y: 0, z: 0 },
      angular: { x: 0, y: 0, z: cmd.angular },
    });
  }

  clearStop(): void {
    this.resumeTopic?.publish({});
  }
}

function safeJson(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
