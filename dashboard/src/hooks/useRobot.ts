import { useCallback, useEffect, useState } from 'react';
import { emptyTelemetry, type ConnectionState, type RobotSource, type Telemetry } from '../data/RobotSource';
import { distanceM, type LatLon } from '../lib/geo';

export interface RobotState {
  telemetry: Telemetry;
  connection: ConnectionState;
  connectionDetail?: string;
  /** Positions driven so far (thinned to one point per TRAIL_STEP_M). */
  trail: LatLon[];
}

const TRAIL_STEP_M = 1.0;
const TRAIL_MAX = 5000;

export function appendTrail(trail: LatLon[], p: LatLon | null): LatLon[] {
  if (!p) return trail;
  const last = trail[trail.length - 1];
  if (last && distanceM(last, p) < TRAIL_STEP_M) return trail;
  const next = [...trail, p];
  return next.length > TRAIL_MAX ? next.slice(next.length - TRAIL_MAX) : next;
}

/** Connects the source for the lifetime of the component and mirrors its data into state. */
export function useRobot(source: RobotSource): RobotState & { clearTrail: () => void } {
  const [state, setState] = useState<RobotState>({
    telemetry: emptyTelemetry(),
    connection: 'connecting',
    trail: [],
  });

  useEffect(() => {
    const offT = source.onTelemetry((telemetry) =>
      setState((s) => ({ ...s, telemetry, trail: appendTrail(s.trail, telemetry.position) })),
    );
    const offC = source.onConnection((connection, connectionDetail) =>
      setState((s) => ({ ...s, connection, connectionDetail })),
    );
    source.connect();
    return () => {
      offT();
      offC();
      source.disconnect();
    };
  }, [source]);

  const clearTrail = useCallback(() => {
    setState((s) => ({ ...s, trail: s.telemetry.position ? [s.telemetry.position] : [] }));
  }, []);

  return { ...state, clearTrail };
}
