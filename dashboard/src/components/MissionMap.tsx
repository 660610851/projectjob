import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { MapContainer, Marker, Polyline, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import type { LatLon } from '../lib/geo';
import type { Waypoint, WaypointStatus } from '../lib/waypoints';
import { waypointStatus } from '../lib/waypoints';
import type { GpsFix } from '../data/RobotSource';
import { CrosshairIcon, FitIcon } from './Icons';

interface Props {
  center: LatLon;
  robot: LatLon | null;
  headingDeg: number | null;
  fix: GpsFix;
  trail: LatLon[];
  waypoints: Waypoint[];
  activeIndex: number | null;
  running: boolean;
  editable: boolean;
  onAdd: (p: LatLon) => void;
  onMove: (id: string, p: LatLon) => void;
}

const FIX_TEXT: Record<GpsFix, string> = { none: 'No fix', gps: 'GPS', dgps: 'DGPS', rtk: 'RTK' };

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// The robot marker (26px) is smaller than a waypoint badge (30px) and stays on top, so the robot
// is always visible but only hides a waypoint number when it is almost on that waypoint.
const robotIcon = L.divIcon({
  className: 'robot-marker',
  html:
    '<svg class="robot-icon" width="26" height="26" viewBox="0 0 34 34" aria-hidden="true">' +
    '<circle cx="17" cy="17" r="15" class="robot-halo"/>' +
    '<path d="M17 5 L25 27 L17 22 L9 27 Z" class="robot-arrow"/></svg>',
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

const iconCache = new Map<string, L.DivIcon>();
function waypointIcon(n: number, status: WaypointStatus): L.DivIcon {
  const key = `${n}-${status}`;
  let icon = iconCache.get(key);
  if (!icon) {
    icon = L.divIcon({
      className: 'wp-marker-wrap',
      html: `<div class="wp-marker wp-${status}">${n}</div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
    iconCache.set(key, icon);
  }
  return icon;
}

const STATUS_TEXT: Record<WaypointStatus, string> = { done: 'done', next: 'next', planned: 'planned' };

function ClickToAdd({ enabled, onAdd }: { enabled: boolean; onAdd: (p: LatLon) => void }) {
  useMapEvents({
    click(e) {
      if (enabled) onAdd({ lat: e.latlng.lat, lon: e.latlng.lng });
    },
  });
  return null;
}

/** Keeps Leaflet's size in sync with its (responsive) container. */
function AutoResize() {
  const map = useMap();
  useEffect(() => {
    const ro = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    ro.observe(map.getContainer());
    return () => ro.disconnect();
  }, [map]);
  return null;
}

function FollowRobot({ robot, follow, onUserPan }: { robot: LatLon | null; follow: boolean; onUserPan: () => void }) {
  const map = useMap();
  useMapEvents({ dragstart: onUserPan });
  useEffect(() => {
    if (follow && robot) map.panTo([robot.lat, robot.lon], { animate: !prefersReducedMotion() });
  }, [follow, robot, map]);
  return null;
}

function RobotMarker({ robot, headingDeg }: { robot: LatLon; headingDeg: number | null }) {
  const ref = useRef<L.Marker>(null);
  useEffect(() => {
    const el = ref.current?.getElement()?.querySelector<SVGElement>('.robot-icon');
    if (el) el.style.transform = `rotate(${headingDeg ?? 0}deg)`;
  });
  return (
    <Marker
      ref={ref}
      position={[robot.lat, robot.lon]}
      icon={robotIcon}
      keyboard={false}
      interactive={false}
      zIndexOffset={1000}
    />
  );
}

function FitButton({ map, points }: { map: L.Map | null; points: LatLon[] }) {
  return (
    <button
      type="button"
      className="btn btn-icon map-btn"
      aria-label="Fit robot and waypoints in view"
      title="Fit to mission"
      disabled={!map || points.length === 0}
      onClick={() => {
        if (!map) return;
        if (points.length === 1) map.setView([points[0].lat, points[0].lon], 19);
        else if (points.length > 1)
          map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lon])), { padding: [48, 48], maxZoom: 19 });
      }}
    >
      <FitIcon />
    </button>
  );
}

export function MissionMap(p: Props) {
  const [follow, setFollow] = useState(false);
  const [map, setMap] = useState<L.Map | null>(null);
  const plan = useMemo(() => p.waypoints.map((w) => [w.lat, w.lon] as [number, number]), [p.waypoints]);
  const trail = useMemo(() => p.trail.map((t) => [t.lat, t.lon] as [number, number]), [p.trail]);
  const next = p.activeIndex !== null ? p.waypoints[p.activeIndex] : undefined;
  const fitPoints = useMemo(() => (p.robot ? [p.robot, ...p.waypoints] : p.waypoints), [p.robot, p.waypoints]);

  return (
    <section className="card map-panel" aria-label="Mission map">
      <MapContainer
        center={[p.center.lat, p.center.lon]}
        zoom={18}
        maxZoom={20}
        className="map"
        ref={setMap}
        zoomControl
        attributionControl
        keyboard
      >
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          maxNativeZoom={19}
          maxZoom={20}
        />
        <AutoResize />
        <ClickToAdd enabled={p.editable} onAdd={p.onAdd} />
        <FollowRobot robot={p.robot} follow={follow} onUserPan={() => setFollow(false)} />

        {trail.length > 1 && <Polyline positions={trail} pathOptions={{ className: 'trail-line', interactive: false }} />}
        {plan.length > 1 && <Polyline positions={plan} pathOptions={{ className: 'plan-line', interactive: false }} />}
        {p.running && p.robot && next && (
          <Polyline
            positions={[
              [p.robot.lat, p.robot.lon],
              [next.lat, next.lon],
            ]}
            pathOptions={{ className: 'next-line', interactive: false }}
          />
        )}

        {p.waypoints.map((w, i) => {
          const status = waypointStatus(i, p.activeIndex);
          return (
            <Marker
              key={w.id}
              position={[w.lat, w.lon]}
              icon={waypointIcon(i + 1, status)}
              draggable={p.editable}
              title={`${i + 1}. ${w.name} (${STATUS_TEXT[status]})`}
              alt={`${i + 1}. ${w.name}`}
              eventHandlers={{
                dragend: (e) => {
                  const ll = (e.target as L.Marker).getLatLng();
                  p.onMove(w.id, { lat: ll.lat, lon: ll.lng });
                },
              }}
            />
          );
        })}

        {p.robot && <RobotMarker robot={p.robot} headingDeg={p.headingDeg} />}
      </MapContainer>

      <div className="map-tools">
        <button
          type="button"
          className="btn btn-icon map-btn"
          aria-label="Follow robot"
          aria-pressed={follow}
          title="Follow robot"
          onClick={() => setFollow((f) => !f)}
          disabled={!p.robot}
        >
          <CrosshairIcon />
        </button>
        <FitButton map={map} points={fitPoints} />
      </div>

      <div className="map-hint" aria-live="polite">
        {p.editable ? 'Click the map to add a waypoint, drag to move' : 'Editing locked during mission'}
      </div>

      <div className="map-readout">
        <span className="readout-fix">{FIX_TEXT[p.fix]}</span>
        <span className="num">{p.robot ? `${p.robot.lat.toFixed(5)}, ${p.robot.lon.toFixed(5)}` : '—'}</span>
      </div>
    </section>
  );
}
