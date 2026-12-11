/** Pure helpers that turn raw telemetry into what the status bar shows. */

import type { ConnectionState, MissionStatus } from '../data/RobotSource';
import type { DriveMode, TeleopState } from './teleop';

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'stop' | 'manual';

export interface ModeView {
  label: string;
  detail: string;
  tone: Tone;
}

export function deriveMode(
  linkLost: boolean,
  mission: MissionStatus,
  driveMode: DriveMode = 'auto',
  teleop: TeleopState | null = null,
): ModeView {
  const n = (mission.activeIndex ?? 0) + 1;
  const of = `waypoint ${Math.min(n, mission.total)} of ${mission.total}`;
  if (linkLost) return { label: 'LINK LOST', detail: 'no telemetry', tone: 'stop' };
  if (driveMode === 'manual') {
    if (teleop?.lock === 'stop') return { label: 'MANUAL', detail: 'STOP latched', tone: 'stop' };
    if (teleop?.lock === 'link') return { label: 'MANUAL', detail: 'robot link lock', tone: 'stop' };
    if (teleop?.lock === 'estop') return { label: 'MANUAL', detail: 'e-stop', tone: 'stop' };
    return { label: 'MANUAL', detail: 'keyboard', tone: 'manual' };
  }
  switch (mission.state) {
    case 'running':
      return { label: 'AUTO', detail: of, tone: 'accent' };
    case 'paused':
      return { label: 'PAUSED', detail: of, tone: 'warn' };
    case 'stopped':
      return { label: 'STOPPED', detail: 'operator stop', tone: 'stop' };
    case 'done':
      return { label: 'IDLE', detail: 'mission complete', tone: 'ok' };
    default:
      return { label: 'IDLE', detail: 'no mission', tone: 'neutral' };
  }
}

export type LinkLevel = 'ok' | 'slow' | 'connecting' | 'lost';

export function deriveLink(
  connection: ConnectionState,
  linkLost: boolean,
  everReceived: boolean,
  latencyMs: number | null,
): LinkLevel {
  if (linkLost) return 'lost';
  if (connection === 'connecting' && !everReceived) return 'connecting';
  if (latencyMs !== null && latencyMs > 250) return 'slow';
  return 'ok';
}

/** Cellular RSRP (dBm) to 0-4 bars. */
export function signalBars(dbm: number | null): number {
  if (dbm === null) return 0;
  if (dbm >= -80) return 4;
  if (dbm >= -90) return 3;
  if (dbm >= -100) return 2;
  if (dbm >= -110) return 1;
  return 0;
}
