/** Pure helpers that turn raw telemetry into what the status bar shows. */

import type { ConnectionState, MissionStatus } from '../data/RobotSource';

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'stop';

export interface ModeView {
  label: string;
  detail: string;
  tone: Tone;
}

export function deriveMode(linkLost: boolean, mission: MissionStatus): ModeView {
  const n = (mission.activeIndex ?? 0) + 1;
  const of = `Waypoint ${Math.min(n, mission.total)} of ${mission.total}`;
  if (linkLost) return { label: 'LINK LOST', detail: 'No telemetry', tone: 'stop' };
  switch (mission.state) {
    case 'running':
      return { label: 'AUTO', detail: of, tone: 'accent' };
    case 'paused':
      return { label: 'PAUSED', detail: of, tone: 'warn' };
    case 'stopped':
      return { label: 'STOPPED', detail: 'Operator stop', tone: 'stop' };
    case 'done':
      return { label: 'IDLE', detail: 'Mission complete', tone: 'ok' };
    default:
      return { label: 'IDLE', detail: 'No mission', tone: 'neutral' };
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
