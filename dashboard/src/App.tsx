import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { config } from './config';
import { createSource } from './data/createSource';
import { MockSource } from './data/MockSource';
import { useNow } from './hooks/useNow';
import { useRobot } from './hooks/useRobot';
import { useStopHotkey } from './hooks/useStopHotkey';
import { useTheme } from './hooks/useTheme';
import { distanceM, etaSeconds, type LatLon } from './lib/geo';
import { deriveLink, deriveMode } from './lib/status';
import { parseSavedWaypoints, waypointReducer, type WaypointAction } from './lib/waypoints';
import { Controls } from './components/Controls';
import { LinkBanner } from './components/LinkBanner';
import { MissionMap } from './components/MissionMap';
import { StatusBar } from './components/StatusBar';
import { TelemetryTiles } from './components/TelemetryTiles';
import { CameraGrid } from './components/CameraGrid';
import { WaypointList } from './components/WaypointList';

const WAYPOINTS_KEY = 'husky-dashboard-waypoints';

function loadWaypoints() {
  try {
    return parseSavedWaypoints(localStorage.getItem(WAYPOINTS_KEY));
  } catch {
    return parseSavedWaypoints(null);
  }
}

export default function App() {
  const [source] = useState(createSource);
  const [startedAt] = useState(() => Date.now());
  const robot = useRobot(source);
  const { telemetry: t, connection } = robot;
  const [theme, toggleTheme] = useTheme();
  const now = useNow(250);
  const [wpState, dispatch] = useReducer(waypointReducer, undefined, loadWaypoints);
  const waypoints = wpState.items;

  useEffect(() => {
    try {
      localStorage.setItem(WAYPOINTS_KEY, JSON.stringify(waypoints.map(({ name, lat, lon }) => ({ name, lat, lon }))));
    } catch {
      /* storage full or unavailable */
    }
  }, [waypoints]);

  // Link watchdog (UI side). The robot runs its own watchdog on /dashboard/heartbeat.
  const everReceived = t.receivedAt > 0;
  const silentForMs = now - (everReceived ? t.receivedAt : startedAt);
  const linkLost = silentForMs > config.linkTimeoutMs;

  const mission = t.mission;
  const missionActive = mission.state === 'running' || mission.state === 'paused';
  const editable = !missionActive;
  const activeIndex = mission.state === 'idle' ? null : mission.activeIndex;
  const nextWp = missionActive && activeIndex !== null ? waypoints[activeIndex] : undefined;
  const nextDistanceM = nextWp && t.position ? distanceM(t.position, nextWp) : null;
  const etaS = nextDistanceM !== null && t.speedMps !== null ? etaSeconds(nextDistanceM, t.speedMps) : null;

  const mode = deriveMode(linkLost, mission);
  const link = deriveLink(connection, linkLost, everReceived, t.latencyMs);

  // Editing a finished or stopped plan clears the old progress.
  const edit = useCallback(
    (a: WaypointAction) => {
      if (a.type !== 'rename' && (mission.state === 'stopped' || mission.state === 'done')) source.resetMission();
      dispatch(a);
    },
    [mission.state, source],
  );

  const handleStop = useCallback(() => source.stop(), [source]);
  useStopHotkey(handleStop);

  const handleStart = () => {
    robot.clearTrail();
    source.startMission(waypoints.map(({ name, lat, lon }) => ({ name, lat, lon })));
  };

  let startBlockedReason: string | undefined;
  if (linkLost) startBlockedReason = 'Start disabled: link lost';
  else if (connection !== 'connected') startBlockedReason = 'Start disabled: not connected';
  else if (waypoints.length === 0) startBlockedReason = 'Add a waypoint on the map first';
  const canStart = !startBlockedReason;

  const center = useMemo<LatLon>(() => ({ ...config.home }), []);

  const videoDisabledReason =
    source.kind === 'mock' && !config.mockVideo
      ? 'Mock data source: cameras are off. Set VITE_MOCK_VIDEO=true to show go2rtc cameras with the mock robot, or VITE_SOURCE=ros.'
      : undefined;

  return (
    <div className={linkLost ? 'app link-lost' : 'app'}>
      <StatusBar
        robotName={config.robotName}
        mode={mode}
        link={link}
        latencyMs={t.latencyMs}
        signalDbm={t.signalDbm}
        batteryPct={t.batteryPct}
        batteryV={t.batteryV}
        sourceLabel={source.label}
        theme={theme}
        onToggleTheme={toggleTheme}
        onTestLinkDrop={source instanceof MockSource ? () => source.simulateLinkDrop(6000) : undefined}
      />
      {linkLost && <LinkBanner silentForMs={silentForMs} detail={robot.connectionDetail} />}

      <main className="layout">
        <MissionMap
          center={center}
          robot={t.position}
          headingDeg={t.headingDeg}
          fix={t.fix}
          trail={robot.trail}
          waypoints={waypoints}
          activeIndex={activeIndex}
          running={mission.state === 'running'}
          editable={editable}
          onAdd={(p) => edit({ type: 'add', lat: p.lat, lon: p.lon })}
          onMove={(id, p) => edit({ type: 'move', id, lat: p.lat, lon: p.lon })}
        />

        <aside className="side" aria-label="Robot details and controls">
          <CameraGrid disabledReason={videoDisabledReason} />
          <TelemetryTiles
            speedMps={t.speedMps}
            headingDeg={t.headingDeg}
            missionDistanceM={mission.distanceM}
            nextDistanceM={nextDistanceM}
            etaS={etaS}
            cpuPct={t.cpuPct}
            cpuTempC={t.cpuTempC}
            uploadMbps={t.uploadMbps}
          />
          <WaypointList
            waypoints={waypoints}
            activeIndex={activeIndex}
            editable={editable}
            canAddAtRobot={t.position !== null}
            onAddAtRobot={() => t.position && edit({ type: 'add', lat: t.position.lat, lon: t.position.lon })}
            dispatch={edit}
          />
          <Controls
            missionState={mission.state}
            canStart={canStart}
            startBlockedReason={startBlockedReason}
            onStart={handleStart}
            onPause={() => source.pause()}
            onResume={() => source.resume()}
            onStop={handleStop}
          />
        </aside>
      </main>
    </div>
  );
}
