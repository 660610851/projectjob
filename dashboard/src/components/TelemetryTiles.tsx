import type { ReactNode } from 'react';
import { compassPoint, formatDuration } from '../lib/geo';

interface Props {
  speedMps: number | null;
  headingDeg: number | null;
  missionDistanceM: number;
  nextDistanceM: number | null;
  etaS: number | null;
  cpuPct: number | null;
  cpuTempC: number | null;
  uploadMbps: number | null;
  /** Manual mode: one row (speed, heading, upload); mission tiles make room for the drive panel. */
  manual?: boolean;
}

function Tile({ label, value, unit, sub }: { label: string; value: string; unit?: string; sub?: ReactNode }) {
  return (
    <div className="tile">
      <dt className="tile-label">{label}</dt>
      <dd className="tile-body">
        <span className="tile-value num">
          {value}
          {unit && <span className="unit">{unit}</span>}
        </span>
        <span className="tile-sub">{sub ?? ' '}</span>
      </dd>
    </div>
  );
}

const fmt = (v: number | null, digits: number) => (v === null ? '—' : v.toFixed(digits));

export function TelemetryTiles(p: Props) {
  const dist = p.missionDistanceM;
  return (
    <dl className={p.manual ? 'tiles tiles-manual' : 'tiles'} aria-label="Telemetry">
      <Tile label="Speed" value={fmt(p.speedMps, 2)} unit="m/s" />
      <Tile
        label="Heading"
        value={p.headingDeg === null ? '—' : String(Math.round(p.headingDeg) % 360).padStart(3, '0')}
        unit="°"
        sub={p.headingDeg === null ? undefined : <span className="num">{compassPoint(p.headingDeg)}</span>}
      />
      {!p.manual && (
        <Tile
          label="Mission distance"
          value={dist >= 1000 ? (dist / 1000).toFixed(2) : dist.toFixed(1)}
          unit={dist >= 1000 ? 'km' : 'm'}
        />
      )}
      {!p.manual && (
        <Tile
          label="To next"
          value={fmt(p.nextDistanceM, 1)}
          unit="m"
          sub={
            p.nextDistanceM === null ? undefined : (
              <>
                ETA <span className="num">{p.etaS === null ? '—' : formatDuration(p.etaS)}</span>
              </>
            )
          }
        />
      )}
      {!p.manual && (
        <Tile
          label="Mini PC CPU"
          value={fmt(p.cpuPct, 0)}
          unit="%"
          sub={
            p.cpuTempC === null ? undefined : (
              <span className="num">
                {p.cpuTempC.toFixed(0)}
                <span className="unit">°C</span>
              </span>
            )
          }
        />
      )}
      <Tile label="Upload" value={fmt(p.uploadMbps, 1)} unit="Mbps" />
    </dl>
  );
}
