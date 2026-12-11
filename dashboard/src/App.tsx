import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { config } from './config';
import { createSource } from './data/createSource';
import { MockSource } from './data/MockSource';
import { useNow } from './hooks/useNow';
import { useRobot } from './hooks/useRobot';
import { useStopHotkey } from './hooks/useStopHotkey';
import { useTheme } from './hooks/useTheme';
import { useKeyboardTeleop } from './hooks/useKeyboardTeleop';
import { useMediaQuery } from './hooks/useMediaQuery';
import { clampMaxSpeed, parseSavedMaxSpeed, type DriveMode, type TwistCmd } from './lib/teleop';
import { ManualDrivePanel } from './components/ManualDrivePanel';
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
/** Remembered across reloads so a reload never flips the mode (that would clear a latched STOP). */
const MODE_KEY = 'husky-dashboard-mode';
const MAX_SPEED_KEY = 'husky-dashboard-max-speed';
/** /teleop/state older than this is treated as missing. */
const TELEOP_STALE_MS = 2000;

function loadMode(): DriveMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'manual' ? 'manual' : 'auto';
  } catch {
    return 'auto';
  }
}

function loadMaxSpeed(): number {
  try {
    return parseSavedMaxSpeed(localStorage.getItem(MAX_SPEED_KEY));
  } catch {
    return parseSavedMaxSpeed(null);
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

function loadWaypoints() {
  try {
    return parseSavedWaypoints(localStorage.getItem(WAYPOINTS_KEY));
  } catch {
    return parseSavedWaypoints(null);
  }
}

export default function App() {
  const [driveMode, setDriveMode] = useState<DriveMode>(loadMode);
  const [source] = useState(() => {
    const s = createSource();
    s.setMode(driveMode);
    return s;
  });
  const [maxSpeed, setMaxSpeed] = useState(loadMaxSpeed);
  const hasKeyboard = !useMediaQuery('(hover: none) and (pointer: coarse)');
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

  const manual = driveMode === 'manual';
  const teleopState = t.teleop && now - t.teleopAt < TELEOP_STALE_MS ? t.teleop : null;
  const mode = deriveMode(linkLost, mission, driveMode, teleopState);
  const link = deriveLink(connection, linkLost, everReceived, t.latencyMs);

  // Editing a finished or stopped plan clears the old progress.
  const edit = useCallback(
    (a: WaypointAction) => {
      if (a.type !== 'rename' && (mission.state === 'stopped' || mission.state === 'done')) source.resetMission();
      dispatch(a);
    },
    [mission.state, source],
  );

  // Keyboard teleop: only in Manual, with the link up and no latched STOP.
  const sendTeleop = useCallback((cmd: TwistCmd) => source.sendTeleop(cmd), [source]);
  const teleopEnabled = manual && !linkLost && connection === 'connected' && teleopState?.lock !== 'stop';
  const teleop = useKeyboardTeleop(teleopEnabled, maxSpeed, sendTeleop);
  const { releaseAll } = teleop;

  const handleStop = useCallback(() => {
    releaseAll();
    source.stop();
  }, [source, releaseAll]);
  useStopHotkey(handleStop);

  const handleDriveMode = (next: DriveMode) => {
    if (next === driveMode) return;
    // Stop driving first (zeros go out while the robot is still in Manual).
    releaseAll();
    // Manual pauses a running mission; Auto never restarts it (operator presses Resume).
    if (next === 'manual' && mission.state === 'running') source.pause();
    source.setMode(next);
    setDriveMode(next);
    save(MODE_KEY, next);
  };

  const handleMaxSpeed = (v: number) => {
    const c = clampMaxSpeed(v);
    setMaxSpeed(c);
    save(MAX_SPEED_KEY, String(c));
  };

  const handleStart = () => {
    robot.clearTrail();
    source.startMission(waypoints.map(({ name, lat, lon }) => ({ name, lat, lon })));
  };

  let startBlockedReason: string | undefined;
  if (manual) startBlockedReason = 'Manual mode: switch to Auto to start';
  else if (linkLost) startBlockedReason = 'Start disabled: link lost';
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
        driveMode={driveMode}
        onDriveMode={handleDriveMode}
        sourceLabel={source.label}
        theme={theme}
        onToggleTheme={toggleTheme}
        onTestLinkDrop={source instanceof MockSource ? () => source.simulateLinkDrop(6000) : undefined}
      />
      {linkLost && <LinkBanner silentForMs={silentForMs} detail={robot.connectionDetail} manual={manual} />}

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
            manual={manual}
          />
          {manual ? (
            <ManualDrivePanel
              keys={teleop.keys}
              fast={teleop.fast}
              cmd={teleop.cmd}
              maxSpeed={maxSpeed}
              onMaxSpeed={handleMaxSpeed}
              teleop={teleopState}
              speedMps={t.speedMps}
              linkLost={linkLost}
              hasKeyboard={hasKeyboard}
              onClearStop={() => source.clearStop()}
            />
          ) : (
            <WaypointList
              waypoints={waypoints}
              activeIndex={activeIndex}
              editable={editable}
              canAddAtRobot={t.position !== null}
              onAddAtRobot={() => t.position && edit({ type: 'add', lat: t.position.lat, lon: t.position.lon })}
              dispatch={edit}
            />
          )}
          <Controls
            missionState={mission.state}
            canStart={canStart}
            startBlockedReason={startBlockedReason}
            resumeBlockedReason={manual ? 'Switch to Auto to resume' : undefined}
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
